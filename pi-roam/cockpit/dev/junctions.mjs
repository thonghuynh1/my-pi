// Windows refuses directory symlinks without Developer Mode: in this process alone, they are made as junctions.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

if (process.platform === "win32") {
	const { symlink } = fs.promises;
	fs.promises.symlink = (target, path, type) =>
		symlink(target, path, fs.statSync(target, { throwIfNoEntry: false })?.isDirectory() ? "junction" : type);
	syncBuiltinESMExports();
}
