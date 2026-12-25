import assert from "node:assert/strict";
import { it } from "node:test";
import { type Key, keyAction } from "../clipboard.ts";

const key = (k: string, mods: Partial<Key> = {}): Key => ({ type: "keydown", key: k, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods });

it("copies with Ctrl+C only over a selection, so Ctrl+C alone still interrupts the agent", () => {
	assert.equal(keyAction(key("c", { ctrlKey: true }), true), "copy");
	assert.equal(keyAction(key("c", { ctrlKey: true }), false), "type");
	assert.equal(keyAction(key("C", { ctrlKey: true, shiftKey: true }), false), "copy");
	assert.equal(keyAction({ ...key("c", { ctrlKey: true }), type: "keyup" }, true), "type");
});

it("leaves Ctrl+V, Ctrl+Shift+V and Cmd+V to the page's paste, and other keys to the agent", () => {
	assert.equal(keyAction(key("v", { ctrlKey: true }), false), "paste");
	assert.equal(keyAction(key("V", { ctrlKey: true, shiftKey: true }), false), "paste");
	assert.equal(keyAction(key("v", { metaKey: true }), false), "paste");
	assert.equal(keyAction(key("c", { metaKey: true }), true), "copy");
	assert.equal(keyAction(key("d", { ctrlKey: true }), true), "type");
	assert.equal(keyAction(key("c", { ctrlKey: true, altKey: true }), true), "type");
	assert.equal(keyAction(key("c"), true), "type");
});
