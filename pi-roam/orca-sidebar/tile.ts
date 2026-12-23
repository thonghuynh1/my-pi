// A project's tile: its name's first letter on a colour its id decides, so a rename keeps the colour.

/** How many tile colours sidebar.module.css has. */
const COLORS = 4;

/** The tile of the place `id` named `name`. */
export function tileOf(id: string, name: string): { readonly letter: string; readonly color: number } {
	let hash = 0;
	for (const char of id) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 65_521;
	const [first = "?"] = name.trim();
	return { letter: first.toLocaleUpperCase(), color: hash % COLORS };
}
