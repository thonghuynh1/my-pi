// The watch's loop: the first look at once, so a page opened right after Pi restarts sees its agents without waiting a
// whole period first; then one every `ms`, a look still running skipping the turn rather than overlapping it.

/** Starts looking; the answer stops it. */
export function startLooking(look: () => Promise<void>, ms: number, failed: (error: unknown) => void): () => void {
	let looking = false;
	let stopped = false;
	const turn = () => {
		if (looking || stopped) return;
		looking = true;
		let running: Promise<void>;
		try {
			running = look();
		} catch (error) {
			running = Promise.reject(error);
		}
		void running.catch(failed).finally(() => {
			looking = false;
		});
	};
	turn();
	const timer = setInterval(turn, ms);
	return () => {
		stopped = true;
		clearInterval(timer);
	};
}
