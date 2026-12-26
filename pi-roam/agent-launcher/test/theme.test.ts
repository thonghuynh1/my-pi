import assert from "node:assert/strict";
import { it } from "node:test";
import { isDark, themeOf } from "../theme.ts";

it("keeps the dark ground when Rex's theme is light, so an agent drawn for dark isn't left on white", () => {
	assert.deepEqual(themeOf({ background: "ffffff", foreground: "1e1e1e", cursor: "000000" }), {});
	assert.deepEqual(themeOf({ background: "#f5f5f5" }), {});
	assert.deepEqual(themeOf({ foreground: "202020" }), {});
});

it("draws in Rex's colors when its theme is dark", () => {
	assert.deepEqual(themeOf({ background: "1e1e2e", foreground: "cdd6f4", cursor: "f5e0dc" }), {
		background: "#1e1e2e",
		foreground: "#cdd6f4",
		cursor: "#f5e0dc",
	});
	assert.deepEqual(themeOf({ foreground: "#eeeeee", background: "nope" }), { foreground: "#eeeeee" });
	assert.equal(isDark("#2e3440"), true);
	assert.equal(isDark("#d8dee9"), false);
});
