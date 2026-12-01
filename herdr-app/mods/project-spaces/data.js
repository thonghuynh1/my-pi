// Pure helpers shared by the native mod and Node tests.
export const normalize = path => {
  const raw = path ?? "";
  // Backslash is a legal Unix filename character, not always a separator.
  const p = /^[A-Za-z]:[\\/]|^\\\\/.test(raw) ? raw.replace(/\\/g, "/") : raw;
  return p === "/" ? p : p.replace(/\/+$/, "");
};
export const pathKey = path => {
  const p = normalize(path);
  return /^[A-Za-z]:\//.test(p) || p.startsWith("//") ? p.toLowerCase() : p;
};
export const inside = (path, root) => {
  const p = pathKey(path), r = pathKey(root);
  return !!r && (p === r || p.startsWith(r + "/"));
};
export const projectKey = (machine, common) => JSON.stringify([machine ?? null, pathKey(common)]);
export const basename = path => normalize(path).split("/").pop() || path;
export function parseWorktrees(text) {
  const out = [];
  let row;
  // --porcelain -z: fields and records are NUL separated; paths are never quoted.
  for (const field of text.split("\0")) {
    if (field.startsWith("worktree ")) {
      row = { path: field.slice(9), branch: null, main: out.length === 0 };
      out.push(row);
    } else if (row) {
      if (field.startsWith("branch ")) row.branch = field.slice(7).replace(/^refs\/heads\//, "");
      else if (field.startsWith("HEAD ")) row.head = field.slice(5);
      else if (field === "bare") row.bare = true;
      else if (field === "locked" || field.startsWith("locked ")) row.locked = field.slice(7) || true;
      else if (field === "prunable" || field.startsWith("prunable ")) row.prunable = field.slice(9) || true;
    }
  }
  return out;
}
export function parseStatus(text) {
  const result = { dirty: false, ahead: null, behind: null, upstream: null };
  for (const line of text.split("\n")) {
    if (line.startsWith("# branch.upstream ")) result.upstream = line.slice(18);
    else if (line.startsWith("# branch.ab ")) {
      const match = /^# branch.ab \+(\d+) -(\d+)$/.exec(line);
      if (match) { result.ahead = Number(match[1]); result.behind = Number(match[2]); }
    } else if (line && !line.startsWith("# ")) result.dirty = true;
  }
  return result;
}
export function place(space, ps) {
  const tabs = new Set((space.tabs ?? []).map(tab => tab.id));
  return ps.find(p => tabs.has(p.tab) && p.cwd)?.cwd || space.folder;
}
// Prepare roots once, not once per worktree × space × location on every render.
function checkoutLookup(rows) {
  const roots = rows.filter(row => !row.bare).map(row => {
    const path = row.path;
    return { row, key: pathKey(path), length: path.length };
  }).sort((a, b) => b.length - a.length);
  const cache = new Map();
  return path => {
    if (cache.has(path)) return cache.get(path);
    const key = pathKey(path);
    const row = roots.find(root => root.key && (key === root.key || key.startsWith(root.key + "/")))?.row;
    cache.set(path, row);
    return row;
  };
}
export function checkoutFor(path, rows) {
  return checkoutLookup(rows)(path);
}
// A row-to-spaces map for the whole project. Row identity, deepest-checkout
// precedence, machine boundaries and input space order are preserved.
export function projectSpaceIndex(rows, sp, ps, machine) {
  const lookup = checkoutLookup(rows), index = new Map();
  for (const space of sp) {
    if ((space.machine ?? null) !== (machine ?? null)) continue;
    const owned = new Set(locations(space, ps).map(lookup).filter(Boolean));
    for (const row of owned) {
      if (!index.has(row)) index.set(row, []);
      index.get(row).push(space);
    }
  }
  return index;
}
export function locations(space, ps) {
  const tabs = new Set((space.tabs ?? []).map(tab => tab.id));
  return [...new Set([space.folder, ...ps.filter(p => tabs.has(p.tab)).map(p => p.cwd)].filter(Boolean))];
}
export function spacesFor(row, rows, sp, ps, machine) {
  return projectSpaceIndex(rows, sp, ps, machine).get(row) || [];
}
// Session resume registry: one row per agent turns a recorded session
// (resume.* terminal labels, written by the session-bridge hooks) back into
// the shell line that reopens it. Ids are flag-safe; paths are quoted.
export const RESUME_AGENTS = {
  pi: { name: "Pi", line: s => `pi --session "${s}"` },
  claude: { name: "Claude", line: s => `claude --resume ${s}` },
  codex: { name: "Codex", line: s => `codex resume ${s}` },
  copilot: { name: "Copilot", line: s => `copilot --resume=${s}` },
  cursor: { name: "Cursor", line: s => `cursor-agent --resume ${s}` },
  opencode: { name: "OpenCode", line: s => `opencode --session ${s}` },
  antigravity: { name: "Antigravity", line: s => `agy --conversation ${s}` },
  gemini: { name: "Gemini", line: s => `gemini --resume ${s}` },
};
export function resumeCommand(app, session) {
  const row = RESUME_AGENTS[app];
  return row && session ? row.line(session) : null;
}
export function resumeName(app) {
  return RESUME_AGENTS[app]?.name || app;
}
// Panes whose agent is gone but whose session was recorded: a shell in the
// foreground (or no live agent report) carrying resume.* labels. This is the
// shape of every pane after a reboot, when the core restores shells only.
export function resumablePanes(panes, terminals) {
  const byAddress = new Map((terminals || []).map(t => [t.address, t]));
  const out = [];
  for (const pane of panes || []) {
    if (!pane.terminal) continue;
    const labels = byAddress.get(pane.terminal)?.labels || {};
    const app = labels["resume.app"], session = labels["resume.session"];
    if (!resumeCommand(app, session)) continue;
    const atShell = pane.program?.shell === true || (!pane.program && !pane.status);
    if (!atShell) continue;
    out.push({ pane: pane.pane, terminal: pane.terminal, tab: pane.tab, app, session, kind: labels["resume.kind"] || "id" });
  }
  return out;
}
// A main checkout's named space, shown dimmed beside the project (after
// Orca's better-sidebar): tstack names spaces after their task, so the task
// stays visible without hiding the repo. Null when the space is unnamed or
// its name already says the project.
export function spaceAside(space, projectName) {
  if (!space?.named || !projectName || !space.name) return null;
  return space.name !== projectName && !space.name.includes(projectName) ? space.name : null;
}
export function removalBlock(row, open) {
  if (!row) return "Worktree is no longer registered. Refresh the list.";
  if (row.main || row.bare) return "The main checkout cannot be removed here.";
  if (open) return "Close its Herdr spaces and terminals before removing it.";
  if (!row.prunable && !row.locked && (row.error || !row.status)) return "Could not verify the worktree status.";
  return null;
}
