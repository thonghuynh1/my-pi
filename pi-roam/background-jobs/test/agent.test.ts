// The whole way on a real server with real session workers: an agent starts a job, ends its turn, answers its person
// meanwhile, and is told when the job finished, also when Pi restarted in between.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type SessionId } from "@earendil-works/pi-roam/v1";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";

const DEPLOY = fileURLToPath(new URL("../dev/deploy.mjs", import.meta.url));
let t: TestServer;
let folder: string;
let owner: PagePerson;
beforeEach(async () => {
	folder = await realpath(await mkdtemp(join(tmpdir(), "roam-agent-")));
	process.env.PI_DURABLE_JOBS_DIR = join(folder, "jobs");
	// The copy Pi loads: without node_modules, whose built-in plugins would lie inside this one.
	execFileSync(process.execPath, [DEPLOY, folder]);
	t = await testServer({ plugins: [join(folder, "background-jobs"), TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
});
afterEach(async () => {
	await t?.close(context);
	await rm(folder, { recursive: true, force: true, maxRetries: 50 });
});

/** A session of its own whose model answers with `script`. */
async function session(script: readonly string[]): Promise<SessionId> {
	const things = await thingsStore(t.host, context);
	const provider = await testModelProvider(t, { workspace: things.pi, by: owner, script }, context);
	const workspace = await things.makeWorkspace(
		{
			workspace: things.pi,
			kind: SessionWorkspace.name,
			name: "Jobs",
			input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
			by: { kind: "person", person: owner.person },
		},
		context,
	);
	// Cast: a session's id is its workspace's.
	return workspace as unknown as SessionId;
}

const say = (to: SessionId, text: string) =>
	t.host.root(
		async (root) =>
			(await root.get(SessionControl, { session: to })).send(
				{ text, author: { kind: "person", person: owner.person, name: "Ann" }, requestId: text },
				root,
			),
		context,
	);

/** The agent's final answers once there are `count`: each with who it answered. */
async function answers(of: SessionId, count: number): Promise<string[]> {
	let last: string[] = [];
	for (let i = 0; i < 300; i++) {
		last = await t.host.root(async (root) => {
			const { answers } = await (await root.get(SessionControl, { session: of })).answer({ entries: 100 }, root);
			return answers.map(
				({ author, text }) => `${author !== null && "name" in author ? author.name : "?"}: ${text}`,
			);
		}, context);
		if (last.length >= count) return last;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(`only ${JSON.stringify(last)}; the server reported ${JSON.stringify(t.errors.map(String))}`);
}

it("lets the agent answer its person while a job runs, then tells it once", async () => {
	const gate = join(folder, "go");
	const s = await session([
		callAnswer("bg_run", { command: `until [ -e '${gate.replaceAll("\\", "/")}' ]; do sleep 0.2; done; echo done` }),
		"Started, go on.",
		"4.",
		"It finished.",
		"Told twice!",
	]);
	await say(s, "Run it.");
	assert.deepEqual(await answers(s, 1), ["Ann: Started, go on."]);
	await say(s, "2+2?");
	assert.deepEqual(await answers(s, 2), ["Ann: Started, go on.", "Ann: 4."]);
	execFileSync(process.execPath, ["-e", "fs.writeFileSync(process.argv[1], '')", gate]);
	assert.deepEqual((await answers(s, 3)).at(-1), "Background jobs: It finished.");
	await new Promise((resolve) => setTimeout(resolve, 1500));
	assert.equal((await answers(s, 3)).length, 3);
	// Ours alone: Pi's own plugins report theirs too (ssh, on Windows).
	assert.deepEqual(
		t.errors.map((error) => JSON.stringify(error)).filter((error) => error.includes("background")),
		[],
	);
});

it("tells of a job that outlived Pi's restart", async () => {
	const s = await session([callAnswer("bg_run", { command: "sleep 6; echo outlived" }), "Started.", "It finished."]);
	await say(s, "Run it.");
	await answers(s, 1);
	t = await t.restart(context);
	assert.deepEqual((await answers(s, 2)).at(-1), "Background jobs: It finished.");
});

it("refuses waiting for a running job by sleeping", async () => {
	const s = await session([
		callAnswer("bg_run", { command: "sleep 60" }),
		callAnswer("bash", { command: `touch '${join(folder, "ran").replaceAll("\\", "/")}'` }),
		callAnswer("bash", { command: `sleep 1; touch '${join(folder, "slept").replaceAll("\\", "/")}'` }),
		callAnswer("bg_kill", { jobId: "bg-1" }),
		"Stopped.",
		"It was killed.",
	]);
	await say(s, "Run it.");
	assert.deepEqual((await answers(s, 2)).at(-1), "Background jobs: It was killed.");
	assert.equal(existsSync(join(folder, "ran")), true);
	assert.equal(existsSync(join(folder, "slept")), false);
});
