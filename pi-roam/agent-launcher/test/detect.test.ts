// What the agents' screens say, on screens they drew (Antigravity 1.6.3, Claude Code 2.1.336, Codex 0.177.4), cut to
// their last lines; the dialogs marked so are worded as Herdr's rules quote them.
import assert from "node:assert/strict";
import { it } from "node:test";
import { detect, type Found } from "../detect.ts";
import { Track } from "../track.ts";

const RULE = "─".repeat(60);
const says = (expected: Found, screen: string, title = "") =>
	assert.equal(detect(title, screen.split("\n")), expected, screen);

it("reads Antigravity", () => {
	says("idle", `  ok\n${RULE}\n>\n${RULE}\n? for shortcuts            auto · Gemini Neon · medium`);
	says(
		"idle",
		` ┃ Introducing Gemini Helium\n ┃ esc to dismiss\n${RULE}\n>\n${RULE}\n? for shortcuts     auto · Gemini Neon`,
	);
	says(
		"working",
		`> Run this\n⢿ Generating...\n└ Tip: Press esc to interrupt generation.\n${RULE}\n>\n${RULE}\nesc to cancel      auto`,
	);
	says(
		"working",
		`● Ran (ping) (ctrl+o to expand)\n⣟ Running command... 6s\n${RULE}\n>\n${RULE}\nesc to cancel       auto · Gemini`,
	);
	says(
		"needs",
		"Do you trust the contents of this project?\n> Yes, I trust this folder\n  No, exit\n  ↑/↓ Navigate · enter Confirm\n                  auto · Gemini Neon · high",
	);
	// Worded as Herdr's rules quote them.
	says("needs", `Run it?\n  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command\nesc to cancel       Gemini`);
	says("needs", "Which one?\n  ↑/↓ Navigate · enter Select · esc Skip\nesc to cancel      Gemini");
	says("idle", `> /\n  /model\n  ↑/↓ Navigate · enter Select · tab Complete\n? for shortcuts      Gemini`);
});

it("reads Claude Code", () => {
	says(
		"idle",
		`${RULE}\n❯ Try "how does <filepath> work?"\n${RULE}\n  ⏵⏵ auto mode on (shift+tab to cycle)`,
		"✳ Claude Code",
	);
	says(
		"idle",
		`  ⎿  Interrupted · What should Claude do instead?\n${RULE}\n❯\n${RULE}\n  ⏸ manual mode on · ? for shortcuts`,
	);
	says("working", `* Flummoxing… (2s · ↓ 82 tokens)\n${RULE}\n❯\n${RULE}\n  ⏸ manual mode on · esc to interrupt`);
	says("working", `✻ Pondering… (72s · ↓ 4k tokens)\n${RULE}\n❯\n${RULE}\n  ⏸ manual mode on`);
	says("working", `${RULE}\n❯\n${RULE}\n  ⏵⏵ auto mode on`, "◐ Fix the build");
	says(
		"needs",
		" curl.exe -s https://example.com -o probe.html\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel · Tab to amend · ctrl+x r to report unwanted prompt",
	);
	says("needs", " Security guide\n ❯ No, exit\n   Yes, I trust this folder\n Enter to confirm · Esc to cancel");
});

it("reads Codex", () => {
	const foot = "› Ask Codex to do anything\n  gpt-6.3-astra high · ~\\sample\n  ← for agents · ? for shortcuts";
	says("idle", `• ok\n${foot}`);
	// Its logo is drawn in the letters of a spinner.
	says("idle", `   ⢸⣿⣿⣇ ⠸⣿⣿⣷⣦⣼⣿⣿\n ⣿⣿⡇ ⣠⣿⣿⣿\n${foot}`);
	says("working", `• Working (4s • esc to interrupt) · Running hook\n${foot}`);
	says("working", foot, "⠹ sample");
	says("needs", "› 1. Update now\n  2. Skip\n  enter continue · esc skip");
	says("needs", foot, "[!] Action Required");
});

it("tells the shell's prompt from an agent's", () => {
	says("shell", "PowerShell 7.7.1\nPS C:\\Users\\Admin\\sample> ");
	says("shell", "ann@box:~/sample$ ");
	says("idle", "PS C:\\Users\\Admin\\sample> agy\nStand-in");
});

it("is done once it worked and stopped, until it is seen", () => {
	const track = new Track();
	const take = (...found: Found[]) => found.map((each) => track.take(each)).at(-1);
	take("shell", "shell", "shell");
	assert.equal(track.state, "idle", "the shell before the command is typed");
	take("needs", "idle", "idle");
	assert.equal(track.state, "idle", "a question answered before any work");
	take("working", "idle");
	assert.equal(track.state, "working", "one frame between two steps");
	take("working", "needs");
	assert.equal(track.state, "needs");
	take("working", "idle", "idle");
	assert.equal(track.state, "done");
	take("idle", "idle");
	assert.equal(track.state, "done", "until it is seen");
	track.seen();
	assert.equal(track.state, "idle");
	assert.equal(take("shell"), undefined);
	assert.equal(take("shell"), "gone");
});

it("takes cmd's and zsh's prompts for a shell, so nothing is typed into one", () => {
	assert.equal(detect("", ["C:\\Users\\me>"]), "shell");
	assert.equal(detect("", ["me@mac ~ %"]), "shell");
});

it("treats empty screens and bare shell banners as blank so booting shells never trip Track or drop Resume", () => {
	says("blank", "");
	says("blank", "   \n\n  ");
	says("blank", "PowerShell 7.7.1");
	says("blank", "Windows PowerShell\nCopyright (C) Microsoft Corporation. All rights reserved.");
	says("blank", "PowerShell 7.7.1\nPS F:\\MyWork\\my-home> agy --add-dir 'C:\\hooks\\abc'");
	const track = new Track();
	assert.equal(track.take("blank"), undefined);
	assert.equal(track.take("blank"), undefined);
	assert.equal(track.take("shell"), undefined);
	assert.equal(track.take("shell"), undefined);
	assert.equal(track.state, "idle");
});

it("keeps Antigravity working while a subagent runs, and recovers a stuck hook-told working state after steady idle", () => {
	says(
		"working",
		`  ● Agent(self: S5.2 Proof) · 8m18s\n${RULE}\n? for shortcuts      auto · Gemini Neon · high · 1 subagent · /agents`,
	);
	const track = new Track();
	track.told("working");
	for (let i = 0; i < 5; i += 1) {
		track.take("idle");
		assert.equal(track.state, "working");
	}
	track.take("idle");
	assert.equal(track.state, "done");
});
