import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import type { RexTerminal } from "../contract.ts";
import { Screens } from "../screens.ts";

it("keeps a terminal's last screen across restarts, forgets it with the terminal, and prunes week-old ones", async () => {
	const root = await mkdtemp(join(tmpdir(), "screens-"));
	try {
		const a = "block:01ab" as RexTerminal;
		await new Screens(root).save(a, "\x1b[2Jhello");
		assert.equal(await new Screens(root).get(a), "\x1b[2Jhello");
		await new Screens(root).save("block:02cd" as RexTerminal, "x".repeat(300 * 1024));
		assert.equal(await new Screens(root).get("block:02cd" as RexTerminal), undefined);
		assert.equal(existsSync(join(root, "screens", "02cd.vt")), false);
		const later = new Screens(root);
		await later.drop(a);
		assert.equal(await later.get(a), undefined);
		await later.save(a, "again");
		const old = new Date(Date.now() - 8 * 24 * 60 * 60_000);
		await utimes(join(root, "screens", "01ab.vt"), old, old);
		await later.prune();
		assert.equal(await new Screens(root).get(a), undefined);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
