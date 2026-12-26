// On a real server with real workers: a subagent started without a model runs on the default one, and when that model is
// at its usage limit it goes on on the main agent's, as the rule tells the main agent.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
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
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";

const DEPLOY = fileURLToPath(new URL("../dev/deploy.mjs", import.meta.url));
let t: TestServer;
let folder: string;
/** A model endpoint at its usage limit, and the models asked of it. */
let limited: Server;
let asked: string[];
beforeEach(async () => {
	folder = await realpath(await mkdtemp(join(tmpdir(), "roam-limit-")));
	asked = [];
	limited = createServer((request, response) => {
		let body = "";
		request.on("data", (chunk) => {
			body += String(chunk);
		});
		request.on("end", () => {
			asked.push((JSON.parse(body || "{}") as { model?: string }).model ?? "");
			response.writeHead(429, { "content-type": "application/json" });
			const message = "You have hit your ChatGPT usage limit (plus plan). Try again in ~90 min.";
			response.end(JSON.stringify({ error: { message, type: "insufficient_quota", code: "insufficient_quota" } }));
		});
	});
	await new Promise<void>((done) => limited.listen(0, "127.0.0.1", done));
	process.env.PI_CODING_AGENT_DIR = join(folder, "agent");
	await mkdir(join(folder, "agent", "agents"), { recursive: true });
	await writeFile(
		join(folder, "agent", "agents", "models.json"),
		JSON.stringify({ subagents: { default: "limited/sol:medium" } }),
	);
	// The copy Pi loads: without node_modules, whose built-in plugins would lie inside this one.
	execFileSync(process.execPath, [DEPLOY, folder]);
	t = await testServer({ plugins: [join(folder, "subagent-default"), TEST_MODEL_PROVIDER] }, context);
});
afterEach(async () => {
	await t?.close(context);
	limited.close();
	await rm(folder, { recursive: true, force: true, maxRetries: 50 });
});

const script = (code: string) => callAnswer("codemode", { code });

it("moves a subagent at its limit to the main agent's model, where it goes on", async () => {
	const { port } = limited.address() as AddressInfo;
	await writeFile(
		join(t.dataDir, "models.json"),
		JSON.stringify({
			providers: {
				limited: {
					baseUrl: `http://127.0.0.1:${port}/v1`,
					api: "openai-completions",
					apiKey: "none",
					models: [{ id: "sol", reasoning: true }],
				},
			},
		}),
	);
	await new Promise((resolve) => setTimeout(resolve, 3000));
	const owner = await machineOwner(t, context);
	const things = await thingsStore(t.host, context);
	const provider = await testModelProvider(
		t,
		{
			workspace: things.pi,
			by: owner,
			// The subagent, once on this model, answers from the same script: its own spawn is refused, then "Waiting.".
			script: [
				script(`return await tools.pi__subagents__tools__spawn({ name: "helper", task: "Look." }).catch(String);`),
				"Waiting.",
				script(
					`await tools.pi__subagents__tools__update({ name: "helper", model: null });
					 return await tools.pi__subagents__tools__send({ to: "helper", message: "Go on." });`,
				),
				"Moved it to my model: its own is at its limit.",
				"Got its report.",
			],
		},
		context,
	);
	const session = (await things.makeWorkspace(
		{
			workspace: things.pi,
			kind: SessionWorkspace.name,
			name: "Limits",
			input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
			by: { kind: "person", person: owner.person },
		},
		context,
	)) as unknown as SessionId;
	const control = <T>(use: (c: Awaited<ReturnType<typeof open>>, root: Root) => Promise<T>) =>
		t.host.root(async (root) => use(await open(root), root), context);
	type Root = Parameters<Parameters<typeof t.host.root>[0]>[0];
	const open = (root: Root) => root.get(SessionControl, { session });
	await control((c, root) =>
		c.send({ text: "Go.", author: { kind: "person", person: owner.person, name: "Ann" }, requestId: "go" }, root),
	);
	let said: string[] = [];
	for (let i = 0; i < 400 && said.length < 3; i++) {
		await new Promise((resolve) => setTimeout(resolve, 100));
		const { answers } = await control((c, root) => c.answer({ entries: 100 }, root));
		said = answers.map(({ author, text }) => `${author?.kind}: ${text}`);
	}
	assert.deepEqual(said, [
		"person: Waiting.",
		"subagent: Moved it to my model: its own is at its limit.",
		"subagent: Got its report.",
	]);
	assert.ok(asked.length > 0 && asked.every((model) => model === "sol"), `asked ${asked.join()}`);
});
