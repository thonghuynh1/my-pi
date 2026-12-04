// Renders one Pi subagent's event log inside a herdr terminal and reports its status
// (OSC 7501), so herdr lists it as an agent under the parent Pi.
import { closeSync, openSync, readSync, fstatSync, rmSync } from "node:fs";

const [file, parentPid] = process.argv.slice(2);
const POLL_MS = 200;
const LINGER_MS = 10 * 60 * 1000;
const PARENT_CHECK_MS = 5000;

const esc = "\x1b";
const dim = (s) => `${esc}[2m${s}${esc}[22m`;
const bold = (s) => `${esc}[1m${s}${esc}[22m`;
const color = (code, s) => `${esc}[${code}m${s}${esc}[39m`;
const out = (s) => process.stdout.write(s.replace(/\r?\n/g, "\r\n"));
const status = (state) => process.stdout.write(`${esc}]7501;state=${state}:app=pi${esc}\\`);

function parentAlive() {
	try {
		process.kill(Number(parentPid), 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}

function quit() {
	try { rmSync(file, { force: true }); } catch {}
	process.exit(0);
}

let atLineStart = true;
const line = (s) => {
	out(`${atLineStart ? "" : "\n"}${s}\n`);
	atLineStart = true;
};

function render(event) {
	switch (event.t) {
	case "start":
		status("working");
		line(bold(`◆ Pi subagent · ${event.name || event.type}`));
		line(dim(event.cwd));
		line(dim(event.task.length > 600 ? `${event.task.slice(0, 599)}…` : event.task));
		line("");
		break;
	case "text":
		out(event.d);
		atLineStart = event.d.endsWith("\n");
		break;
	case "tool":
		line(color(36, `→ ${event.name}`) + (event.summary ? ` ${dim(event.summary)}` : ""));
		break;
	case "tool_end":
		if (event.isError) line(color(31, `  ✗ ${event.name} failed`));
		break;
	case "end":
		line("");
		if (event.status === "completed") line(color(32, bold("✓ completed")));
		else line(color(31, bold(`✗ ${event.error || "failed"}`)));
		if (event.output && event.status !== "completed") line(dim(event.output.slice(-2000)));
		line(dim("Closes in 10 minutes."));
		status(event.status === "completed" ? "done" : "error");
		setTimeout(quit, LINGER_MS).unref();
		break;
	}
}

let fd;
let offset = 0;
let partial = "";
function poll() {
	try {
		fd ??= openSync(file, "r");
		const size = fstatSync(fd).size;
		if (size <= offset) return;
		const buffer = Buffer.alloc(size - offset);
		readSync(fd, buffer, 0, buffer.length, offset);
		offset = size;
		const lines = (partial + buffer.toString("utf8")).split("\n");
		partial = lines.pop() ?? "";
		for (const text of lines) if (text) render(JSON.parse(text));
	} catch {
		// The log may not exist yet or may be mid-write; the next poll catches up.
	}
}

for (const signal of ["SIGINT", "SIGBREAK"]) process.on(signal, quit);
process.on("exit", () => { if (fd !== undefined) closeSync(fd); });
setInterval(poll, POLL_MS);
setInterval(() => { if (!parentAlive()) quit(); }, PARENT_CHECK_MS);
poll();
