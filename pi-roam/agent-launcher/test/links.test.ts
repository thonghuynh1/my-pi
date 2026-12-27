import assert from "node:assert/strict";
import { it } from "node:test";
import { findLinksInLine, parseLinkTarget } from "../links.ts";

it("parses http(s) URLs and blocks unsafe protocols", () => {
	assert.deepEqual(parseLinkTarget("http://127.0.0.1:5299/projections"), {
		kind: "url",
		url: "http://127.0.0.1:5299/projections",
	});
	assert.deepEqual(parseLinkTarget("https://example.com/docs/page_(1)."), {
		kind: "url",
		url: "https://example.com/docs/page_(1)",
	});
	assert.equal(parseLinkTarget("javascript:alert(1)"), undefined);
	assert.equal(parseLinkTarget("data:text/html,hi"), undefined);
});

it("parses file:// OSC 8 URIs including Windows drive letters, spaces, and line anchors", () => {
	assert.deepEqual(parseLinkTarget("file:///F:/MyWork/tstack/.scratch/plan.spec.json"), {
		kind: "file",
		path: "F:/MyWork/tstack/.scratch/plan.spec.json",
	});
	assert.deepEqual(parseLinkTarget("file:///F:/MyWork/my%20docs/readme.md#L42C7"), {
		kind: "file",
		path: "F:/MyWork/my docs/readme.md",
		line: 42,
		column: 7,
	});
	assert.deepEqual(parseLinkTarget("file:///Users/me/app.ts:18"), {
		kind: "file",
		path: "/Users/me/app.ts",
		line: 18,
	});
});

it("parses Windows, POSIX, relative, and bare file paths with line/col suffixes", () => {
	assert.deepEqual(parseLinkTarget("F:\\MyWork\\my-pi\\pi-roam\\agent-launcher\\rex-view.tsx:120:4"), {
		kind: "file",
		path: "F:\\MyWork\\my-pi\\pi-roam\\agent-launcher\\rex-view.tsx",
		line: 120,
		column: 4,
	});
	assert.deepEqual(parseLinkTarget("rex-view.tsx(244,4)"), {
		kind: "file",
		path: "rex-view.tsx",
		line: 244,
		column: 4,
	});
	assert.deepEqual(parseLinkTarget("app/modules/cli/lib/worker.ts:15"), {
		kind: "file",
		path: "app/modules/cli/lib/worker.ts",
		line: 15,
	});
	assert.deepEqual(parseLinkTarget("~/docs/notes.md"), {
		kind: "file",
		path: "~/docs/notes.md",
	});
	// Slash commands and version numbers are not file links.
	assert.equal(parseLinkTarget("/agents"), undefined);
	assert.equal(parseLinkTarget("/model"), undefined);
	assert.equal(parseLinkTarget("1.6.4"), undefined);
});

it("finds multiple non-overlapping URLs and file paths on one line without splitting URLs", () => {
	const line =
		"See https://example.com/a/b.ts and F:/MyWork/code-viewer/src/live.tsx:22 (also recovery-pointer-boundary.test.ts).";
	const links = findLinksInLine(line);
	assert.equal(links.length, 3);
	assert.deepEqual(
		links.map((each) => ({ text: each.text, target: each.target })),
		[
			{ text: "https://example.com/a/b.ts", target: { kind: "url", url: "https://example.com/a/b.ts" } },
			{
				text: "F:/MyWork/code-viewer/src/live.tsx:22",
				target: { kind: "file", path: "F:/MyWork/code-viewer/src/live.tsx", line: 22 },
			},
			{
				text: "recovery-pointer-boundary.test.ts",
				target: { kind: "file", path: "recovery-pointer-boundary.test.ts" },
			},
		],
	);
	for (const link of links) assert.equal(line.slice(link.start, link.end), link.text);
});
