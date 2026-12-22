// A throwaway Pi with a session in a sample folder, the plugin deployed into a temporary folder and tried in Edge (or
// PREVIEW_CHANNEL). Usage: npm run preview. Playwright comes from my-pi.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";

const { chromium } = createRequire(import.meta.url)(
	process.env.PREVIEW_PLAYWRIGHT ?? "../../../node_modules/playwright-core",
);
const shots = process.argv[2] ?? "shots";
const temp = await realpath(await mkdtemp(join(tmpdir(), "file-tools-")));
execFileSync(process.execPath, [fileURLToPath(new URL("deploy.mjs", import.meta.url)), temp]);
const work = join(temp, "sample");
await mkdir(join(work, "src"), { recursive: true });
const code = join(work, "src", "hello.ts");
await writeFile(code, "// Says hello.\r\nexport function hello(name: string) {\r\n\treturn `Hello, you`;\r\n}\r\n");
await writeFile(join(work, "README.md"), "# Sample\n\nSome *text*.\n");
await writeFile(join(work, "page.html"), "<h1>A real page</h1>\n");
await writeFile(join(work, "Dockerfile"), "FROM node\n");
await writeFile(join(work, "latin.txt"), Buffer.from([0x66, 0xe9, 0x66]));
const server = await testServer({ plugins: [join(temp, "file-tools")] }, ctx);
let browser;
try {
	const me = await owner(server, ctx);
	const by = { kind: "person", person: me.person };
	const things = await thingsStore(server.host, ctx);
	const make = async (workspace, kind, name, input) => {
		const made = await things.makeWorkspace({ workspace, kind, name, input, by }, ctx);
		return made.workspace ?? made;
	};
	const project = await make(things.pi, Project.name, "sample", { folder: work });
	const session = await make(project, SessionWorkspace.name, "Try the editor", {});
	const issued = await server.host.root(
		async (c) =>
			(await c.get(SignIns, {})).issue(
				{
					person: me.person,
					name: me.name,
					provider: "test",
					subject: me.person,
					label: "preview",
					kind: "browser",
				},
				c,
			),
		ctx,
	);
	browser = await chromium.launch({ channel: process.env.PREVIEW_CHANNEL ?? "msedge" });
	const context = await browser.newContext({ viewport: { width: 1400, height: 820 } });
	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	page.on("console", (line) => line.type() === "error" && errors.push(line.text()));
	const origin = `http://127.0.0.1:${server.port}`;
	await page.goto(`${origin}/_pi-roam/signed-in`);
	await page.evaluate(([key, token]) => localStorage.setItem(key, token), [SIGN_IN_STORAGE, issued.token]);
	const shot = async (name) => {
		await page.waitForTimeout(400);
		await page.screenshot({ path: `${shots}/${name}.png` });
		console.log("shot", name);
	};
	const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
	page.setDefaultTimeout(20_000);
	try {
		await page.goto(`${origin}/w/${things.pi}/${project}/${session}`, {
			waitUntil: "commit",
			timeout: 90_000,
		});
		await page.getByRole("button", { name: /add a view/i }).click({ timeout: 90_000 });
		await page.getByRole("menuitem", { name: "Files", exact: true }).click();
		await page
			.getByRole("textbox", { name: /message/i })
			.first()
			.waitFor({ timeout: 60_000 });
		const row = (name) => page.locator(`[data-files-entry="${name}"]`);
		await row("src").click({ button: "right" });
		await shot("1-folder-menu");
		await page.locator('[data-file-tools="insert"]').click();
		await row("src").click();
		await row("hello.ts").click({ button: "right" });
		await shot("2-file-menu");
		await page.locator('[data-file-tools="copy"]').click();
		await page.waitForTimeout(200);
		assert.equal(await clipboard(), code);
		await row("hello.ts").click({ button: "right" });
		await page.locator('[data-file-tools="copy-relative"]').click();
		await page.waitForTimeout(200);
		assert.equal(await clipboard(), join("src", "hello.ts"));
		await row("hello.ts").click({ button: "right" });
		await page.locator('[data-file-tools="insert"]').click();
		const chat = () =>
			page
				.getByRole("textbox", { name: /message/i })
				.first()
				.innerText();
		await page.waitForTimeout(300);
		assert.match(await chat(), /src[\s\S]*hello\.ts/, "in the order inserted");
		await shot("3-inserted");

		// A click opens a file as Pi does.
		const edit = async (name) => {
			await row(name).click({ button: "right" });
			await page.locator('[data-file-tools="edit"]').click();
		};
		for (const [name, viewer] of [
			["page.html", "pi.files.page"],
			["README.md", "pi.files.markdown"],
			["hello.ts", "pi.files.text"],
		]) {
			await row(name).click();
			await page.waitForSelector(`[data-files-file$="${name}"] [data-files-status="shown"]`);
			const shown = await page.locator("[data-files-shown]").getAttribute("data-files-shown");
			assert.equal(shown, viewer, name);
			if (name === "page.html") await shot("3b-html-click");
		}
		await row("src").click({ button: "right" });
		assert.equal(await page.locator('[data-file-tools="edit"]').count(), 0, "no Edit for a folder");
		await page.keyboard.press("Escape");
		await edit("hello.ts");
		const editor = page.locator("[data-file-editor]");
		const status = (is) => page.waitForSelector(`[data-file-editor="${is}"]`);
		const content = editor.locator(".cm-content");
		await content.waitFor();
		assert.equal(await page.locator("[data-files-pane-file]").count(), 1, "in the file's own tab");
		await shot("4-editor");
		const before = await readFile(code, "utf8");
		await content.click();
		await page.keyboard.press("Control+End");
		await page.keyboard.type("// added");
		await page.keyboard.press("Enter");
		await status("unsaved");
		assert.equal(await readFile(code, "utf8"), before, "nothing written before the save");
		await shot("5-unsaved");
		await page.keyboard.press("Control+s");
		await status("saved");
		const saved = await readFile(code, "utf8");
		assert.equal(saved, `${before}// added\r\n`);

		// View shows the saved file as Pi does, and so does a click in the tree.
		await editor.getByRole("button", { name: "View", exact: true }).click();
		await editor.waitFor({ state: "detached" });
		await page.locator("[data-files-text]").getByText("// added").waitFor();
		await edit("hello.ts");
		await content.waitFor();
		await row("hello.ts").click();
		await editor.waitFor({ state: "detached" });
		await edit("page.html");
		await editor.waitFor();
		await shot("5b-html-edit");
		await row("page.html").click();
		await editor.waitFor({ state: "detached" });
		await edit("hello.ts");
		await content.waitFor();

		// Changed on disk with nothing unsaved: shown.
		await writeFile(code, `${saved}// by the agent\r\n`);
		await editor.getByText("// by the agent").waitFor();
		await status("saved");
		// Changed on disk under unsaved edits: neither side is lost.
		await content.click();
		await page.keyboard.press("Control+Home");
		await page.keyboard.type("// mine ");
		await writeFile(code, "// theirs\r\n");
		await page.keyboard.press("Control+s");
		await page.waitForSelector('[data-file-editor-trouble="changed"]');
		assert.equal(await readFile(code, "utf8"), "// theirs\r\n", "not written over");
		await shot("6-conflict");
		// The unsaved text outlives another file in its tab.
		await edit("Dockerfile");
		await page.waitForSelector('[data-file-editor-path$="Dockerfile"]');
		await shot("7-dockerfile");
		await edit("hello.ts");
		await status("unsaved");
		await editor.getByText("// mine").waitFor();
		await page.keyboard.press("Escape");
		await content.click();
		await page.keyboard.press("Control+s");
		await page.getByRole("button", { name: "Overwrite with mine" }).click();
		await status("saved");
		assert.match(await readFile(code, "utf8"), /^\/\/ mine .*\r\n/);
		// Undo reaches past a save; discard takes the file's.
		await content.click();
		await page.keyboard.type("x");
		await writeFile(code, "// theirs again\n");
		await page.waitForSelector('[data-file-editor-trouble="changed"]');
		await page.getByRole("button", { name: "Discard mine and reload" }).click();
		await editor.getByText("// theirs again").waitFor();
		await status("saved");
		// Deleted under unsaved edits: said, and made again on Save.
		await content.click();
		await page.keyboard.type("y");
		await rm(code);
		await page.keyboard.press("Control+s");
		await page.waitForSelector('[data-file-editor-trouble="gone"]');
		await shot("8-gone");
		await page.locator("[data-file-editor-trouble] button").click();
		await status("saved");
		assert.match(await readFile(code, "utf8"), /y/);
		await content.click();
		await page.keyboard.press("Control+a");
		await editor.getByRole("button", { name: "Insert into chat" }).click();
		await page.keyboard.press("Control+f");
		await shot("9-selection-in-chat");
		await edit("latin.txt");
		await page.waitForTimeout(800);
		await shot("10-not-utf8");
		console.log("ALL CHECKS PASSED");
	} catch (error) {
		await shot("failed");
		console.log(String(error?.stack ?? error).slice(0, 1500));
	}
	console.log("page errors", errors);
	console.log(
		"server errors",
		server.errors.map((each) => JSON.stringify(each).slice(0, 200)),
	);
} finally {
	await browser?.close();
	await server.close(ctx);
	await rm(temp, { recursive: true, force: true });
}
process.exit(0);
