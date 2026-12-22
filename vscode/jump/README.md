# Jump

The herdr Jump mod for VS Code. Many repos live in one window, and Jump
changes which one is in front. The window never reloads, so processes started
with Run keep going.

Open it with `ctrl+a j`, `space f p`, or the repo name in the status bar. The
list holds the repos in the window, Project Manager's saved projects, and every
git repo directly inside the folders in `jump.repoFolders` (`~/repos` by default).

The popup lists repos open in this window first, as tall rows with a filled
avatar and their tab count, with an accent bar on the one you're in. Other repos
follow as short, quieter rows. The folder most repos share (like `~/repos`) is
named once in the section header instead of on every row.

| Key | Action |
| --- | --- |
| a row's letter | jump there (open repos get single letters first) |
| `j`/`k`, arrows, `ctrl+n`/`ctrl+p` | move |
| `enter` | jump to the selected repo |
| `/` | filter by name; `esc` clears it |
| `q`, `esc` | close |

Open repos use the letter herdr gives a space of the same name in
`~/.config/herdr-app/hints.json`, when there is one.

Jumping to a repo:

1. Adds it to the window if it isn't there yet. Repos are never removed, because
   Run stops a repo's processes when its folder leaves the window.
2. Saves the open tabs of every repo, then closes tabs from the other repos.
   Tabs with unsaved changes stay open.
3. Reopens the tabs you had in the target repo, with the same one in front. With
   no saved tabs, it opens the repo's README (or its first file) as a preview tab.
   A file from the repo is always in front afterwards, so Run knows where you are.
4. Hides the bottom panel and collapses the Explorer.

| Command | Key | Action |
| --- | --- | --- |
| `jump.open` | `ctrl+a j`, `space f p` | Pick a repo and jump to it |
| `jump.search` | `space f s` | Search view limited to the current repo. Clear "files to include" to search all |
| `jump.files` | `space f f` | File picker limited to the current repo |

The current repo is the last one you jumped to or opened a file in.

The first time a second repo joins a one-folder window, VS Code turns the window
into a workspace and restarts its extensions. Jump finishes the jump after the
restart. Save the workspace (File > Save Workspace As) to reopen the same set later.

Saved tabs keep their order but all reopen in one editor group. Source Control
still lists every repo.

Build with `npm install`, `npm test`, then `npm run package`.
