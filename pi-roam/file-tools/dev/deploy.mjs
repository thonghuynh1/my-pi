// Copies the plugin into the Pi's plugin folder (~/.config/pi/server/default/plugins, or the folder given), without its
// dev files, and installs its own dependencies there. Then: Apply, on the Plugins page.
import { execSync } from "node:child_process";
import { cp, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const plugins = process.argv[2] ?? join(homedir(), ".config", "pi", "server", "default", "plugins");
const target = join(plugins, "file-tools");
const left = new Set(["node_modules", "dev", "test", "shots", ".gitignore", "package-lock.json"]);
await mkdir(plugins, { recursive: true });
await rm(target, { recursive: true, force: true });
await cp(root, target, { recursive: true, filter: (path) => !left.has(basename(path)) });
// No peers: Pi Roam in here would count as plugins inside this one.
execSync("npm install --omit=dev --omit=peer --legacy-peer-deps --ignore-scripts --no-audit --no-fund", {
	cwd: target,
	stdio: "inherit",
});
console.log(`Copied to ${target}. Now Apply, on Pi's Plugins page.`);
