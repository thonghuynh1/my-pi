import assert from "node:assert/strict";
import { it } from "node:test";
import { DEFAULT_THEME, isDark, resolveTheme, themeOf } from "../theme.ts";

it("keeps the dark ground when Rex's theme is light, so an agent drawn for dark isn't left on white", () => {
	assert.deepEqual(
		themeOf({ background: "ffffff", foreground: "1e1e1e", cursor: "000000", palette: ["236=#ebebeb", "0=#ffffff"] }),
		{},
	);
	assert.deepEqual(themeOf({ background: "#f5f5f5" }), {});
	assert.deepEqual(themeOf({ foreground: "202020" }), {});
	// resolveTheme resets cleanly to DEFAULT_THEME (dropping any prior extendedAnsi overrides) when Rex switches to light.
	const resolved = resolveTheme({ background: "#ffffff", foreground: "#111111", palette: ["236=#f0f0f0"] });
	assert.equal(resolved.background, DEFAULT_THEME.background);
	assert.equal(resolved.extendedAnsi, undefined);
});

it("draws in Rex's colors and 256-color palette when its theme is dark", () => {
	const parsed = themeOf({
		background: "1e1e2e",
		foreground: "cdd6f4",
		cursor: "f5e0dc",
		palette: ["0=#1a1a1a", "15=#ffffff", "16=#0a0a0a", "236=#323232", "bad=nope"],
	});
	assert.equal(parsed.background, "#1e1e2e");
	assert.equal(parsed.cursorAccent, "#1e1e2e");
	assert.equal(parsed.foreground, "#cdd6f4");
	assert.equal(parsed.cursor, "#f5e0dc");
	assert.equal(parsed.black, "#1a1a1a");
	assert.equal(parsed.brightWhite, "#ffffff");
	assert.equal(parsed.extendedAnsi?.length, 221);
	assert.equal(parsed.extendedAnsi?.[0], "#0a0a0a");
	assert.equal(parsed.extendedAnsi?.[220], "#323232");
	// Missing extended slots keep standard xterm dark colors (never undefined or light).
	assert.equal(parsed.extendedAnsi?.[219], "#262626");
	assert.deepEqual(themeOf({ foreground: "#eeeeee", background: "nope" }), { foreground: "#eeeeee" });
	assert.equal(isDark("#2e3440"), true);
	assert.equal(isDark("#d8dee9"), false);
});
