// The one process that runs code-viewer's cockpit (`host.mjs`): started with the first repo asked for, kept while a
// page watches one, started again should it go.

import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pluginFile } from "@earendil-works/chord/plugins";
import type { Plan } from "./contract.ts";

/** The ports the cockpit may take, the first free one: known before a page loads, whose policy names them. */
const PORTS = [18533, 18534, 18535, 18536, 18537];
export const ORIGINS = PORTS.map((port) => `http://127.0.0.1:${port}`);
const START_MS = 20_000;
/** How long the process stays with no page watching. */
const IDLE_MS = 60_000;
/** Checkouts of code-viewer looked at, `COCKPIT_CODE_VIEWER` before them. */
const CHECKOUTS = ["F:/MyWork/code-viewer", "C:/Hackathon/code-viewer"];

const there = (path: string) =>
	access(path).then(
		() => true,
		() => false,
	);

/** The first checkout of code-viewer that has the projections cockpit, built. */
async function findCheckout(): Promise<string> {
	const own = process.env.COCKPIT_CODE_VIEWER;
	for (const checkout of own === undefined ? CHECKOUTS : [own]) {
		const has = await Promise.all([
			there(join(checkout, "app/modules/projections/lib/server/routes.ts")),
			there(join(checkout, "dist/web/projections.html")),
		]);
		if (has.every(Boolean)) return checkout;
	}
	throw new Error("No code-viewer with the projections cockpit was found (built: pnpm build).");
}

/** What `host.mjs` reads of a plan. */
export type Read = Pick<Plan, "id" | "title" | "feature" | "tests" | "feedback" | "wires"> & {
	readonly folder: string;
	readonly decisions: { readonly waiting: number; readonly total: number };
};

type Running = { readonly process: ChildProcess; readonly origin: string; readonly named: Set<string> };

export class Viewer {
	#running: Promise<Running> | undefined;
	#watching = 0;
	#idle: NodeJS.Timeout | undefined;

	/** Keeps the process while a page watches; what it answers ends that. */
	watch(): () => void {
		this.#watching += 1;
		clearTimeout(this.#idle);
		return () => {
			this.#watching -= 1;
			if (this.#watching === 0) this.#idle = setTimeout(() => this.stop(), IDLE_MS);
		};
	}

	/** Ends the process. */
	stop(): void {
		clearTimeout(this.#idle);
		const running = this.#running;
		this.#running = undefined;
		void running?.then(
			({ process }) => process.kill(),
			() => {},
		);
	}

	/** The plans under `roots`, and the address of their cockpit. */
	async read(roots: readonly string[]): Promise<{ url: string; plans: readonly Read[] }> {
		this.#running ??= this.#start();
		const starting = this.#running;
		const { process, origin, named } = await starting.catch((error: unknown) => {
			if (this.#running === starting) this.#running = undefined;
			throw error;
		});
		const key = createHash("sha256").update(roots.join("\0")).digest("hex").slice(0, 16);
		if (!named.has(key)) {
			named.add(key);
			process.stdin?.write(`${JSON.stringify({ key, roots })}\n`);
		}
		let answer: Response | undefined;
		// The line just written may be behind the first request.
		for (let tries = 0; tries < 20; tries += 1) {
			answer = await fetch(`${origin}/cockpit/summary?at=${key}`, { signal: AbortSignal.timeout(10_000) });
			if (answer.status !== 404) break;
			await new Promise((done) => setTimeout(done, 100));
		}
		if (answer?.ok !== true) throw new Error(`code-viewer answered ${answer?.status}: ${await answer?.text()}`);
		// `host.mjs`'s own answer.
		return { url: `${origin}/projections?at=${key}`, plans: (await answer.json()) as Read[] };
	}

	async #start(): Promise<Running> {
		const checkout = await findCheckout();
		const child = spawn(
			process.execPath,
			["--disable-warning=ExperimentalWarning", pluginFile("host.mjs"), checkout, ...PORTS.map(String)],
			{ stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
		);
		let said = "";
		child.stderr.on("data", (chunk) => {
			said = (said + String(chunk)).slice(-2000);
		});
		// A write to a process just gone: its exit says it.
		child.stdin.on("error", () => {});
		const running = await new Promise<Running>((done, fail) => {
			const late = setTimeout(() => {
				child.kill();
				fail(new Error("code-viewer did not start in time."));
			}, START_MS);
			child.once("error", fail);
			child.once("exit", () => {
				clearTimeout(late);
				fail(new Error(`code-viewer did not start: ${said.trim() || "it ended"}`));
			});
			createInterface({ input: child.stdout }).on("line", (line) => {
				const { origin } = JSON.parse(line) as { origin?: string };
				if (origin === undefined) return;
				clearTimeout(late);
				done({ process: child, origin, named: new Set() });
			});
		});
		child.once("exit", () => {
			this.#running = undefined;
		});
		return running;
	}
}
