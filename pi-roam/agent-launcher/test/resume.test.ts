import assert from "node:assert/strict";
import { it } from "node:test";
import { isConversationId, Resumes, resumeLine, resumeLineOf } from "../resume.ts";

const ID = "79f2524b-d7ba-40ef-94d3-aac7c615cfb3";

it("types the resume line once a restarted terminal's shell shows steady, and only then", () => {
	const resumes = new Resumes();
	resumes.restarted(["block:a", "block:b"], 0);
	assert.equal(resumes.saw("block:a", "shell", 1000), "wait");
	assert.equal(resumes.saw("block:a", "shell", 2500), "type");
	assert.equal(resumes.has("block:a"), false);
	// Rex (or the person) started an agent there first: left alone.
	assert.equal(resumes.saw("block:b", "idle", 1000), "drop");
	assert.equal(resumes.saw("block:b", "shell", 2000), "drop");
	// Never a terminal Rex didn't restart, nor one too late.
	assert.equal(resumes.saw("block:c", "shell", 0), "drop");
	resumes.restarted(["block:d"], 0);
	assert.equal(resumes.saw("block:d", "shell", 3 * 60_000), "drop");
});

it("resumes only a real conversation id, into its own hooks folder", () => {
	assert.equal(resumeLine(ID, "C:\\Users\\me\\.pi-agent-launcher\\hooks\\01ab"), `agy --conversation ${ID} --add-dir 'C:\\Users\\me\\.pi-agent-launcher\\hooks\\01ab'`);
	assert.throws(() => resumeLine("x; rm -rf /", "/h"));
	assert.throws(() => resumeLine(ID, "/home/o'neil/h"));
	assert.equal(isConversationId(ID), true);
	assert.equal(isConversationId(`${ID} --x`), false);
});

it("brings agy and Codex back from the line they were started with, and leaves Claude Code to Rex", () => {
	assert.equal(resumeLineOf("agy --add-dir 'C:\\h\\01ab'", ID), `agy --add-dir 'C:\\h\\01ab' --conversation ${ID}`);
	assert.equal(resumeLineOf("codex -c 'a=1' -c 'hooks.Stop=[]'", ID), `codex -c 'a=1' -c 'hooks.Stop=[]' resume ${ID}`);
	assert.equal(resumeLineOf("claude --mcp-config 'x'", ID), undefined);
	assert.equal(resumeLineOf("codex", "nope"), undefined);
});

it("waits through blank/booting shell screens instead of dropping resume prematurely", () => {
	const resumes = new Resumes();
	resumes.restarted(["block:a"], 0);
	assert.equal(resumes.saw("block:a", "blank", 1000), "wait");
	assert.equal(resumes.saw("block:a", "blank", 2500), "wait");
	assert.equal(resumes.saw("block:a", "shell", 4000), "wait");
	// A transient blank resets the shell steadiness counter without dropping.
	assert.equal(resumes.saw("block:a", "blank", 5500), "wait");
	assert.equal(resumes.saw("block:a", "shell", 7000), "wait");
	assert.equal(resumes.saw("block:a", "shell", 8500), "type");
	assert.equal(resumes.has("block:a"), false);
});

it("strips prior --continue / resume flags before appending a specific conversation, and falls back to launch line", () => {
	assert.equal(
		resumeLineOf("agy --add-dir 'C:\\h\\01ab' --continue", ID),
		`agy --add-dir 'C:\\h\\01ab' --conversation ${ID}`,
	);
	assert.equal(
		resumeLineOf(`agy --add-dir 'C:\\h\\01ab' -c --conversation 11111111-2222-3333-4444-555555555555`, ID),
		`agy --add-dir 'C:\\h\\01ab' --conversation ${ID}`,
	);
	assert.equal(
		resumeLineOf("codex -c 'a=1' resume --last", ID),
		`codex -c 'a=1' resume ${ID}`,
	);
	assert.equal(resumeLineOf("agy --add-dir 'C:\\h\\01ab'"), "agy --add-dir 'C:\\h\\01ab'");
	assert.equal(resumeLineOf("agy --add-dir 'C:\\h\\01ab' --continue"), "agy --add-dir 'C:\\h\\01ab' --continue");
	assert.equal(resumeLineOf("codex -c 'a=1'"), "codex -c 'a=1'");
	assert.equal(resumeLineOf("claude --mcp-config 'x'"), undefined);
});
