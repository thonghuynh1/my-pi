// The watch's loop: its first look runs at once (a page opened right after a restart sees its agents without waiting a
// whole period), the next ones every period, never two at once.
import assert from "node:assert/strict";
import { it, mock } from "node:test";
import { startLooking } from "../core/look-loop.ts";

it("looks at once, then every period, and never overlaps a slow look", async () => {
	mock.timers.enable({ apis: ["setInterval"] });
	try {
		let runs = 0;
		let release: (() => void) | undefined;
		const stop = startLooking(
			() => {
				runs += 1;
				return new Promise<void>((resolve) => {
					release = resolve;
				});
			},
			1500,
			() => undefined,
		);
		assert.equal(runs, 1, "the first look starts without waiting a period");
		mock.timers.tick(1500);
		assert.equal(runs, 1, "a look still running is not started again");
		release?.();
		await Promise.resolve();
		await Promise.resolve();
		mock.timers.tick(1500);
		assert.equal(runs, 2);
		stop();
		release?.();
		mock.timers.tick(3000);
		assert.equal(runs, 2, "stopped: no more looks");
	} finally {
		mock.timers.reset();
	}
});

it("reports a failed look and goes on", async () => {
	mock.timers.enable({ apis: ["setInterval"] });
	try {
		const failures: unknown[] = [];
		let runs = 0;
		const stop = startLooking(
			async () => {
				runs += 1;
				throw new Error("rex away");
			},
			1000,
			(error) => failures.push(error),
		);
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
		mock.timers.tick(1000);
		assert.equal(runs, 2);
		assert.equal(failures.length >= 1, true);
		stop();
	} finally {
		mock.timers.reset();
	}
});
