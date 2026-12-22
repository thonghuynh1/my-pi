// The colours' grammar of a file, by its name (none: plain text).

import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { yaml } from "@codemirror/lang-yaml";
import { StreamLanguage, type StreamParser } from "@codemirror/language";
import { c, cpp, csharp, dart, java, kotlin, scala } from "@codemirror/legacy-modes/mode/clike";
import { diff } from "@codemirror/legacy-modes/mode/diff";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { go } from "@codemirror/legacy-modes/mode/go";
import { lua } from "@codemirror/legacy-modes/mode/lua";
import { powerShell } from "@codemirror/legacy-modes/mode/powershell";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { ruby } from "@codemirror/legacy-modes/mode/ruby";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { standardSQL } from "@codemirror/legacy-modes/mode/sql";
import { swift } from "@codemirror/legacy-modes/mode/swift";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { xml } from "@codemirror/legacy-modes/mode/xml";
import type { Extension } from "@codemirror/state";

const mode = (parser: StreamParser<unknown>) => () => StreamLanguage.define(parser);

/** Each group's extensions, lower case, and its grammar. */
const GROUPS: readonly (readonly [string, () => Extension])[] = [
	["ts mts cts", () => javascript({ typescript: true })],
	["tsx", () => javascript({ typescript: true, jsx: true })],
	["js mjs cjs jsx", () => javascript({ jsx: true })],
	["json jsonc json5 jsonl webmanifest map", json],
	["css scss less pcss", css],
	["html htm vue svelte astro", html],
	["md mdx markdown mdown mkd", markdown],
	["py pyi", python],
	["rs", rust],
	["yml yaml", yaml],
	["dockerfile", mode(dockerFile)],
	["toml lock", mode(toml)],
	["sh bash zsh fish", mode(shell)],
	["ps1 psm1 psd1", mode(powerShell)],
	["c h", mode(c)],
	["cpp cc cxx hpp hh ino", mode(cpp)],
	["cs", mode(csharp)],
	["java", mode(java)],
	["kt kts gradle", mode(kotlin)],
	["scala", mode(scala)],
	["dart", mode(dart)],
	["go", mode(go)],
	["rb", mode(ruby)],
	["lua", mode(lua)],
	["swift", mode(swift)],
	["sql", mode(standardSQL)],
	["xml xaml csproj fsproj vbproj props targets slnx resx config plist svg", mode(xml)],
	["ini conf cfg properties editorconfig env gitconfig npmrc", mode(properties)],
	["diff patch", mode(diff)],
];

const GRAMMARS: ReadonlyMap<string, () => Extension> = new Map(
	GROUPS.flatMap(([names, grammar]) => names.split(" ").map((name) => [name, grammar] as const)),
);

/** The grammar of file `name`. */
export function grammarOf(name: string): Extension {
	return GRAMMARS.get(name.slice(name.lastIndexOf(".") + 1).toLowerCase())?.() ?? [];
}
