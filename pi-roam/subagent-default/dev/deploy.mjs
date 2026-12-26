// Copies the plugin into the Pi's plugin folder (~/.config/pi/server/default/plugins, or the folder given), without its
// dev files: the built-in plugins in node_modules would count as plugins inside this one. Then: Apply, on the Plugins
// page.
import { cp, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const plugins = process.argv[2] ?? join(homedir(), ".config", "pi", "server", "default", "plugins");
const target = join(plugins, "subagent-default");
const left = new Set(["node_modules", "dev", "test", "shots", ".gitignore", "package-lock.json"]);
await mkdir(plugins, { recursive: true });
await rm(target, { recursive: true, force: true });
await cp(root, target, { recursive: true, filter: (path) => !left.has(basename(path)) });
console.log(`Copied to ${target}. Now Apply, on Pi's Plugins page.`);
