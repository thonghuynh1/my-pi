// The gh CLI as the rest of the plugin sees it: one call by argv (never a shell), answering its exit code and output.
// Authentication stays in gh. Pure: the server passes the real runner, tests a fake.

export type GhResult = { readonly code: number; readonly stdout: string; readonly stderr: string };
export type Gh = (args: readonly string[]) => Promise<GhResult>;

/** `gh <args>`'s JSON answer; `allowPartial`: a GraphQL answer with data and errors is still an answer. */
export async function ghJson<T = unknown>(gh: Gh, args: readonly string[], allowPartial = false): Promise<T> {
	const r = await gh(args);
	if (r.code !== 0 && allowPartial) {
		try {
			const response = JSON.parse(r.stdout) as { data?: { viewer?: unknown } };
			if (response.data?.viewer) return response as T;
		} catch {
			// Not JSON: the error below says why.
		}
	}
	if (r.code !== 0) throw new Error(ghMessage(r));
	return JSON.parse(r.stdout || "null") as T;
}

/** What a failed call says, shortened; a rate limit in words people act on. */
export function ghMessage(r: GhResult): string {
	const message = (r.stderr || r.stdout || "GitHub CLI failed").trim();
	if (/rate limit/i.test(message)) return "GitHub rate limit reached. Please try Refresh later.";
	return message.slice(0, 1200);
}

/** "41 minutes ago", "yesterday". */
export function updatedAgo(iso: string, now = Date.now()): string {
	const s = (now - Date.parse(iso)) / 1000;
	if (s < 60) return "just now";
	if (s < 3600) {
		const m = Math.round(s / 60);
		return `${m} minute${m === 1 ? "" : "s"} ago`;
	}
	if (s < 86400) {
		const h = Math.round(s / 3600);
		return `${h} hour${h === 1 ? "" : "s"} ago`;
	}
	const d = Math.floor(s / 86400);
	if (d === 1) return "yesterday";
	if (d < 30) return `${d} days ago`;
	const m = Math.floor(d / 30);
	return m < 12 ? `${m} month${m === 1 ? "" : "s"} ago` : `${Math.floor(m / 12)}y ago`;
}

/** A branch-safe slug of a title. */
export const slug = (s: string): string =>
	s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40)
		.replace(/-+$/, "");
