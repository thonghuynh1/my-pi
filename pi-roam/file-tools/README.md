# File tools

Adds a right-click menu to Pi Roam's Files tree, with an editor for its text files.

## What it adds

A click on a file opens it as Pi always does: a page rendered, Markdown rendered, a picture, code to read. **Right-click
a file or folder** in the tree (Shift+right-click for the browser's own menu) for:

- **Edit** (files): the file's tab becomes an editor. Ctrl+S or **Save** writes the file, Ctrl+F finds and replaces,
  **Insert into chat** adds the file with the line numbers of a selection, and **View** shows the file as before.
- **Insert into chat**: the file or folder as a mention in the session's message.
- **Copy path**, and **Copy relative path** (from the session's folder).

## Rules

- A save reads the file first. One changed since you opened it (by the agent, say) is not written over: you choose
  **Discard mine and reload** or **Overwrite with mine**. A change in the instant between that read and the write can
  still be lost.
- With nothing unsaved, a change on disk shows within about three seconds.
- Unsaved edits stay when the tab closes or shows another file, until the page is reloaded (the browser asks first) or
  this plugin is applied anew.
- UTF-8 files up to 1 MB. Line ends and a byte order mark are kept as they were.
- Saving goes through the Files plugin's upload, so only people with Use on the machine can save.

## How it works

Edit opens the file in Pi's File pane and draws the editor (CodeMirror) there, in the viewers' place; a silent part in
each composer says where to insert; the menu is mounted for the page. Two things lean on what Pi doesn't promise: the
menu asks a tree row what it is by the row's own drag data, and the editor finds the File pane by its
`data-files-pane-file`. Should an update change them, the menu doesn't open, or Edit shows the file without an editor.

## Change it

```sh
npm install --ignore-scripts
npx tsc -p . && npx biome check . && npm test
npm run preview    # a throwaway Pi: tries the menu, saving and every conflict in Edge; screenshots in shots/
npm run deploy     # copies the plugin into Pi's plugin folder; then Apply on the Plugins page
```

Needs Node 26.15.1 or newer (Pi's own is under `%LOCALAPPDATA%\Pi\install\pi-roam\<build>\node\bin`).
