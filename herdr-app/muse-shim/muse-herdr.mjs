import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, watchFile, unwatchFile, rmSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const MUSE_DIR = process.env.MUSE_INSTALL_DIR ?? join(process.env.LOCALAPPDATA ?? "", "Programs", "muse");

// Tool events only matter after a permission prompt: they mean the person answered it.
export const STATUS_HOOKS = {
  UserPromptSubmit: "working",
  PreToolUse: "tool",
  PostToolUse: "tool",
  PermissionRequest: "blocked",
  Stop: "done",
};

function museExe() {
  const version = readFileSync(join(MUSE_DIR, ".muse-version"), "utf8").trim();
  const exe = join(MUSE_DIR, `muse-bin-${version}.exe`);
  if (!existsSync(exe)) throw new Error(`muse-herdr: ${exe} not found`);
  return exe;
}

// muse refuses a second `-c hooks=`, so status hooks join any hooks the caller (tstack) passed.
export function withStatusHooks(args, hookCommand) {
  const at = args.findIndex((arg, i) => /^(-c|--config)$/.test(args[i - 1] ?? "") && arg.startsWith("hooks="));
  const hooks = at === -1 ? {} : JSON.parse(args[at].slice("hooks=".length));
  for (const [event, state] of Object.entries(STATUS_HOOKS)) {
    hooks[event] = [...(hooks[event] ?? []), { hooks: [{ type: "command", command: hookCommand(event, state), timeout: 10 }] }];
  }
  const flag = `hooks=${JSON.stringify(hooks)}`;
  if (at !== -1) return args.with(at, flag);
  const insertAt = args[0] === "exec" ? 1 : 0;
  return [...args.slice(0, insertAt), "-c", flag, ...args.slice(insertAt)];
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// A killed terminal ends the wrapper before its exit handler runs, leaving its folder behind.
function sweepStaleWorkDirs() {
  for (const name of readdirSync(tmpdir())) {
    const pid = Number(/^muse-herdr-(\d+)$/.exec(name)?.[1]);
    if (pid && !isAlive(pid)) rmSync(join(tmpdir(), name), { recursive: true, force: true });
  }
}

function runPlain(args) {
  const child = spawn(museExe(), args, { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 1));
}

function runReporting(args, onInterrupt) {
  sweepStaleWorkDirs();
  const workDir = join(tmpdir(), `muse-herdr-${process.pid}`);
  const stateFile = join(workDir, "state");
  mkdirSync(workDir, { recursive: true });
  writeFileSync(stateFile, "");

  let seen = 0;
  let current = "";
  const report = (state) => {
    if (state === "tool") state = current === "blocked" ? "working" : current;
    if (state === current) return;
    current = state;
    process.stdout.write(`\x1b]7501;state=${state}:app=muse\x1b\\`);
  };
  const drain = () => {
    const states = readFileSync(stateFile, "utf8").split("\n").filter(Boolean);
    for (const state of states.slice(seen)) report(state);
    seen = states.length;
  };
  // muse fires no hook when a turn is interrupted.
  onInterrupt.handler = () => {
    if (current === "working" || current === "blocked") report("idle");
  };

  // Hooks run as small .cmd files: muse mangles hook commands that quote paths.
  const hookCommand = (event, state) => {
    const script = join(workDir, `${event}.cmd`).replaceAll("\\", "/");
    writeFileSync(script, `@echo ${state}>>"${stateFile}"\r\n`);
    return script;
  };

  report("idle");
  watchFile(stateFile, { interval: 250 }, drain);
  const child = spawn(museExe(), withStatusHooks(args, hookCommand), { stdio: "inherit" });
  child.on("exit", (code) => {
    unwatchFile(stateFile);
    rmSync(workDir, { recursive: true, force: true });
    process.exit(code ?? 1);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Ctrl+C belongs to muse; the wrapper must outlive it.
  const onInterrupt = { handler: () => {} };
  for (const signal of ["SIGINT", "SIGBREAK"]) process.on(signal, () => onInterrupt.handler());

  const args = process.argv.slice(2);
  if (!process.env.HC_TERMINAL_ID || args.some((a) => /^(-h|--help|-V|--version)$/.test(a))) runPlain(args);
  else runReporting(args, onInterrupt);
}
