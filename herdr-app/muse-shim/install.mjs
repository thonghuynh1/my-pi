import { copyFileSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const FILES = ["muse.cmd", "muse-herdr.mjs"];

function powershell(script, env = {}) {
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) throw new Error(`powershell failed:\n${result.stderr || result.stdout}`);
  return result.stdout.replace(/\r?\n$/, "");
}

// Read and write the raw registry value so %VAR% entries stay unexpanded.
const readUserPath = () =>
  powershell(`(Get-Item 'HKCU:\\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')`);

function writeUserPath(value) {
  powershell(
    `[Microsoft.Win32.Registry]::SetValue('HKEY_CURRENT_USER\\Environment', 'Path', $env:MUSE_HERDR_NEW_PATH, 'ExpandString');` +
      // Setting any user variable broadcasts WM_SETTINGCHANGE, so new shells see the change.
      `[Environment]::SetEnvironmentVariable('MUSE_HERDR_BROADCAST', '1', 'User');` +
      `[Environment]::SetEnvironmentVariable('MUSE_HERDR_BROADCAST', $null, 'User')`,
    { MUSE_HERDR_NEW_PATH: value },
  );
}

const sameDir = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

export function pathWith(entries, dir) {
  return [dir, ...entries.filter((entry) => entry && !sameDir(entry, dir))];
}

export function pathWithout(entries, dir) {
  return entries.filter((entry) => entry && !sameDir(entry, dir));
}

function main() {
  if (process.platform !== "win32") throw new Error("The muse shim is for Windows.");
  const args = process.argv.slice(2);
  const dirFlag = args.indexOf("--dir");
  const dir = resolve(dirFlag === -1 ? join(homedir(), ".muse-herdr") : args[dirFlag + 1]);
  const before = readUserPath();
  const entries = before.split(";");

  if (args.includes("--uninstall")) {
    writeUserPath(pathWithout(entries, dir).join(";"));
    rmSync(dir, { recursive: true, force: true });
    console.log(`Removed ${dir} and its user PATH entry. Open a new terminal to pick it up.`);
    return;
  }

  const museDir = join(process.env.LOCALAPPDATA ?? "", "Programs", "muse");
  if (!existsSync(join(museDir, ".muse-version"))) console.warn(`warning: muse not found in ${museDir}; install muse first.`);

  mkdirSync(dir, { recursive: true });
  for (const file of FILES) copyFileSync(join(here, file), join(dir, file));
  writeFileSync(join(dir, "user-path-before-install.txt"), `${before}\n`);
  writeUserPath(pathWith(entries, dir).join(";"));
  console.log(`Installed the muse shim in ${dir} and put it first on your user PATH.`);
  console.log(`Previous PATH saved to ${join(dir, "user-path-before-install.txt")}.`);
  console.log("New terminals pick it up. If a new Herdr terminal still finds the old muse first, quit and reopen Herdr App.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
