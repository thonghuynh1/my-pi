import assert from "node:assert/strict";
import { it } from "node:test";
import { isConversationId, Resumes, resumeLine } from "../resume.ts";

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
