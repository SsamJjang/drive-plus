# DRIVE//OS

Google Drive, rebuilt as a keyboard-first operating system: a file explorer with tabs, vim keys,
a fuzzy command palette, an inspector, and a real shell (`dsh`) wired to the Drive API.

```
~/School/AP Physics C$ cat trial-data.csv | grep 45 | wc -l
      2
~/School/AP Physics C$ new doc Lab 4 Notes -o
~/School/AP Physics C$ mv *.pdf ~/Archive && ls -lt | head -n 3
```

## Install

1. `chrome://extensions` → Developer mode → **Load unpacked** → this folder.
2. Click the toolbar icon, press **Alt+Shift+D**, type `dr <query>` in the address bar, or hit the
   **DRIVE//OS** button that appears on drive.google.com.
3. First launch asks for Drive access. The scope is now full `drive` (was `drive.readonly`),
   because the OS writes: mkdir, mv, rm, upload, nano and so on.

No Google account handy? Open `app/index.html?demo`. It boots an in-memory drive with the same API surface.

## Links, tabs, clipboard

The app runs at the real Drive address: `https://drive.google.com/drive/folders/<id>`. Bookmarks, reload,
back/forward and copying the URL work as they do in Drive.

- **Tabs.** `+` or `t` opens one inside the app, middle-click opens a folder in one. `T` opens a folder in a
  new browser tab. Both kinds survive a reload.
- **Copy and paste.** `Ctrl+C` / `Ctrl+X` in any tab, `Ctrl+V` in any other. Pasting outside Drive gives the
  Drive links. Files copied on your computer upload when pasted.
- **Drag.** Drop on a tab to move there, or hover a tab to switch to it first. Hold Ctrl to copy.

## The filesystem

| path | what |
|---|---|
| `~` = `/mydrive` | My Drive |
| `/shared` | Shared with me |
| `/starred` `/recent` `/trash` | the usual |
| `/hot` | ranked by `core/algorithm.js` (recency gravity + stars) |
| `/drives/<name>` | shared drives |
| `id:<fileId>` or a pasted Drive URL | works anywhere a path does |

Spaces: type `_` instead. `cd AP_Physics_C` finds "AP Physics C", and Tab completes to that form.
Matching ignores case. If a real `two_words` and a `two words` both exist, the exact name wins.

## Shell

Quotes, `\` escapes, globs, `|`, `&&`, `||`, `;`, `>` and `>>` (redirect into Drive files), `!!` and `!n`, Tab completion, aliases.
Run `help` for the full list:
`ls cd pwd tree goto open cat head tail grep wc sort uniq echo find search hot select mkdir touch new rm rmdir mv rename cp restore purge star unstar nano upload get share stat du df log perms realpath link whoami uname date neofetch help man clear history alias unalias theme crt pin unpin takeover refresh sleep exit`

Sharing: `share ECECECEC writer` shares the current folder with everyone in that Google Contacts label.
`share report.pdf alex@x.com` shares a specific file with one person, and `labels` lists your labels.
Contact labels need the People API enabled in the Cloud project (the `contacts.readonly` scope is in the manifest).

Every GUI action runs as a shell command and echoes into the terminal, so the two can't drift apart.

## Keys

`?` in the app shows them all. The short version: `j/k/h/l`, `gg/G`, `/` filter, `Ctrl+K` palette,
`:` terminal, `space` select, `Ctrl+C/X/V` (or `y/x/p`) copy/cut/paste, `r` rename, `d` trash (undoable), `N` new folder,
`e` edit, `t` new tab, `T` new browser tab, `1-7` mounts, `v` grid view.

## Takeover mode

`takeover on` makes drive.google.com boot straight into DRIVE//OS, and carries over the folder you opened.
To get classic Drive for one tab, add `?dos=0`.

## Layout

```
manifest.json, background.js   launch points (action, hotkey, omnibox, content button)
content/launcher.*             draws the app on drive.google.com, keeps the address bar in sync
core/algorithm.js              relevance scoring (/hot)
app/index.html, os.css         the OS shell + 6 themes
app/js/util.js                 helpers, kinds, fuzzy matcher, shared storage
app/js/host.js                 address bar, browser history, new browser tabs
app/js/migrate.js              one-time import of old settings
app/js/api.js / mock.js        Drive v3 client / in-memory twin
app/js/vfs.js                  path → node resolution, mounts, cache
app/js/shell.js                dsh: lexer, parser, commands, completion
app/js/term.js                 terminal view
app/js/palette.js              Ctrl+K
app/js/os.js                   explorer, tabs, inspector, editor, keys, drag & drop
app/js/main.js                 boot
```
