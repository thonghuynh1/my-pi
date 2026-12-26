import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SessionJobs } from "../../pi-roam/background-jobs/core/jobs.ts";
import { bashShell } from "../../pi-roam/background-jobs/core/shell.ts";

const core = fileURLToPath(new URL("../../pi-roam/background-jobs/core/", import.meta.url));

const subagentCore = fileURLToPath(new URL("../../pi-roam/subagent-default/core/", import.meta.url));

test("the shared cores import only Node and themselves, so both the CLI and Pi Roam can use them", () => {
  for (const [folder, name] of [core, subagentCore].flatMap((folder) => readdirSync(folder).map((name) => [folder, name]))) {
    const text = readFileSync(join(folder, name), "utf8");
    for (const [, from] of text.matchAll(/\bfrom\s+["']([^"']+)["']|\bimport\s*\(?["']([^"']+)["']/g).map((m) => [m[0], m[1] ?? m[2]]))
      assert.match(from, /^(node:|\.\/)/, `${name} imports ${from}`);
  }
});

async function ended(jobs: SessionJobs, id: string) {
  for (let i = 0; i < 100; i++) {
    jobs.reconcile();
    const job = jobs.get(id)!;
    if (job.status !== "running") return job;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${id} did not end`);
}

test("a job given bash runs in it, whole and killable", async (t) => {
  const shell = await bashShell();
  if (shell === undefined) return t.skip("no bash here");
  const directory = mkdtempSync(join(tmpdir(), "pi-bg-core-"));
  const jobs = new SessionJobs({ directory, supervisor: join(core, "supervisor.mjs") });
  const start = (requestId: string, command: string) => jobs.start({ requestId, command, cwd: directory, shell, notifyOnFinish: true });
  try {
    const said = await ended(jobs, start("a", `for i in 1 2; do echo "line $i"; done\necho 'second "line"'; exit 3`).id);
    assert.equal(said.status, "failed");
    assert.equal(said.exitCode, 3);
    assert.match(jobs.tail(said), /line 1\nline 2\nsecond "line"/);
    const long = start("b", `node -e "setInterval(() => {}, 1000); console.log('up')"`);
    while (!jobs.tail(long).includes("\nup")) await new Promise((resolve) => setTimeout(resolve, 50));
    jobs.kill(long);
    assert.equal((await ended(jobs, long.id)).status, "killed");
    assert.deepEqual(jobs.untold().map((job) => job.id), ["bg-1", "bg-2"]);
  } finally {
    jobs.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
  }
});
