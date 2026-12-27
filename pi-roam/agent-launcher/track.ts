// An agent's state over time: what its screen says now, held against one odd frame; and "done", which no screen says: it
// worked, it stopped, and nobody has looked yet.

import type { Found } from "./detect.ts";

export type AgentState = "working" | "needs" | "done" | "idle";

/** How many looks in a row an end of work, or the shell's prompt, is seen before it counts. */
const STEADY = 2;
/** How many steady idle looks recover a hook-tracked agent whose Stop hook was missed (e.g. Esc cancel or mid-Apply). */
const IDLE_RECOVER = 6;

export class Track {
	state: AgentState = "idle";
	/** Whether the agent showed yet: until then the shell's prompt is only where its command is about to be typed. */
	#shown = false;
	#worked = false;
	#same = 0;
	#gone = 0;
	/**
	 * Whether the agent tells its state through the bridge (its hooks): then its screen says only when it is gone, and when a
	 * turn it is in waits on a person's answer (no hook says that for every agent) or goes on after it.
	 */
	#told = false;

	/** Takes what the screen says; answers `gone` once the agent left its terminal to the shell. */
	take(found: Found): "gone" | undefined {
		if (found === "blank") return undefined;
		if (found === "shell") {
			this.#gone += 1;
			return this.#shown && this.#gone >= STEADY ? "gone" : undefined;
		}
		this.#gone = 0;
		this.#shown = true;
		if (this.#told) {
			if (found === "needs" && this.state === "working") {
				this.#same = 0;
				this.state = "needs";
			} else if (found === "working") {
				this.#same = 0;
				if (this.state === "needs") this.state = "working";
			} else if (found === "idle" && this.state === "working") {
				this.#same += 1;
				if (this.#same >= IDLE_RECOVER) {
					this.#same = 0;
					this.state = "done";
				}
			} else {
				this.#same = 0;
			}
			return undefined;
		}
		if (found === "idle") {
			if (this.state !== "working" && this.state !== "needs") return undefined;
			this.#same += 1;
			if (this.#same < STEADY) return undefined;
			this.state = this.#worked ? "done" : "idle";
			this.#worked = false;
			return undefined;
		}
		this.#same = 0;
		if (found === "working") this.#worked = true;
		this.state = found;
		return undefined;
	}

	/** The agent said what it is doing: so it is, whatever its screen shows, until it says otherwise or is gone. */
	told(state: AgentState): void {
		this.#told = true;
		this.#shown = true;
		this.#same = 0;
		this.#worked = state === "working";
		this.state = state;
	}

	/** The person looked at it. */
	seen(): void {
		if (this.state === "done") this.state = "idle";
	}
}
