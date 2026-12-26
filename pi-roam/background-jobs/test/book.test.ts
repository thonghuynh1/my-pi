// The book of jobs: news told once, kept while it can't be told, and found again by the next server.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { JobBook, type News } from "../book.ts";
import { runJob } from "../core/tools.ts";
import { startFolder } from "../folder.ts";

const supervisor = fileURLToPath(new URL("../core/supervisor.mjs", import.meta.url));
let folder: string;
let told: News[];
let failures: string[];
let refuse: boolean;
let now: number;
beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "roam-jobs-"));
	told = [];
	failures = [];
	refuse = false;
	now = 0;
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 20 }));

const book = () =>
	new JobBook({
		folder,
		supervisor,
		now: () => now,
		failed: (what) => failures.push(what),
		tell: async (news) => {
			if (refuse) throw new Error("archived");
			told.push(news);
		},
	});
const start = (jobs: JobBook, session: string, command: string, notifyOnFinish = true) =>
	runJob(jobs.of(session), { requestId: command, command, cwd: folder, shellLabel: "test", notifyOnFinish });
async function until(done: () => boolean, look: () => void) {
	for (let i = 0; i < 200; i++) {
		look();
		if (done()) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("it did not come");
}

it("tells a session once of a finished job, and only the session that started it", async () => {
	const jobs = book();
	start(jobs, "s1", "echo hello-there");
	start(jobs, "s2", "echo quiet", false);
	await until(
		() => told.length > 0 && jobs.of("s2").running().length === 0,
		() => jobs.look(),
	);
	for (let i = 0; i < 5; i++) jobs.look();
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.deepEqual(
		told.map(({ session }) => session),
		["s1"],
	);
	assert.match(told[0]!.text, /^\[Background Job bg-1 COMPLETED\][\s\S]*hello-there/);
	assert.deepEqual(failures, []);
});

it("tells after a restart of a job that ended while no server ran", async () => {
	const first = book();
	start(first, "s1", `node -e "setTimeout(() => console.log('outlived'), 700)"`);
	first.close();
	await new Promise((resolve) => setTimeout(resolve, 2500));
	const next = book();
	await next.recover();
	await until(
		() => told.length === 1,
		() => next.look(),
	);
	assert.match(told[0]!.text, /outlived/);
	const last = book();
	await last.recover();
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.equal(told.length, 1);
});

it("keeps news a session refuses and tries it later, reporting it once", async () => {
	refuse = true;
	const jobs = book();
	start(jobs, "s1", "echo later");
	await until(
		() => failures.length > 0,
		() => jobs.look(),
	);
	now += 5_000;
	jobs.look();
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(failures.length, 1);
	refuse = false;
	jobs.look();
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(told.length, 0, "waits twice as long after the second refusal");
	now += 10_000;
	await until(
		() => told.length === 1,
		() => jobs.look(),
	);
});

it("takes no session id that is a path", () => {
	assert.throws(() => book().of("../s1"));
});

it("starts in a folder named from the conversation's, and in no missing one", async () => {
	assert.equal(await startFolder(folder, undefined), folder);
	assert.equal(await startFolder(join(folder, "x"), ".."), folder);
	await assert.rejects(startFolder(folder, "missing"), /no folder/);
	if (process.platform === "win32") {
		const bash = folder.replaceAll("\\", "/").replace(/^([A-Za-z]):/, "/$1");
		assert.equal((await startFolder("C:/", bash)).toLowerCase(), folder.toLowerCase());
	}
});
