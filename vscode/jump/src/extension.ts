// Jump: the herdr Jump mod for VS Code. Many repos live in one window (a
// multi-root workspace), and jumping only changes which one is in front:
// its tabs come back, the other repos' tabs close, and the bottom panel hides.
// Nothing is ever removed from the window, so processes started by Run keep going.
import * as vscode from "vscode";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { execFile } from "child_process";
import {
  Repo,
  buildList,
  excludePatterns,
  expandHome,
  folderKey,
  isDirectlyIn,
  parseProjectManager,
  pickLandingFile,
  searchInclude,
  sharedParent,
} from "./repos";
import { JumpPanel } from "./panel";

/** One repo in the popup's list. */
export interface RepoRow {
  repo: Repo;
  inWindow: boolean;
  isCurrent: boolean;
  /** Open tabs for the current repo, saved tabs for the others in the window. */
  tabs: number;
  /** The repo's parent folder, only when it isn't the folder most repos share. */
  where?: string;
}

// globalState: the jump to finish after the window restarts. Adding a second
// folder to a one-folder window turns it into a workspace, which restarts extensions.
const PENDING = "jump.pending";
// globalState: each repo's open tabs, by folderKey, kept across windows.
const TABS = "jump.tabs";
// workspaceState: the folder this window is in.
const CURRENT = "jump.current";

interface Pending {
  path: string;
  at: number;
}

interface SavedTabs {
  uris: string[];
  active?: string;
}

export function activate(context: vscode.ExtensionContext) {
  const jumper = new Jumper(context);
  const panel = new JumpPanel(context, jumper);
  context.subscriptions.push(
    jumper.status,
    vscode.commands.registerCommand("jump.open", () => panel.open()),
    vscode.commands.registerCommand("jump.down", () => panel.move(1)),
    vscode.commands.registerCommand("jump.up", () => panel.move(-1)),
    vscode.commands.registerCommand("jump.search", () => jumper.search()),
    vscode.commands.registerCommand("jump.files", () => jumper.files()),
    vscode.window.onDidChangeActiveTextEditor(() => jumper.followActiveEditor()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => jumper.showStatus()),
  );
  jumper.followActiveEditor();
  void jumper.finishPending();
}

export function deactivate() {}

export class Jumper {
  readonly status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);

  constructor(private readonly context: vscode.ExtensionContext) {
    this.status.command = "jump.open";
    this.status.tooltip = "Jump to another repo";
  }

  /** The folder this window is in: the last one jumped to or edited in. */
  current(): vscode.WorkspaceFolder | undefined {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const saved = this.context.workspaceState.get<string>(CURRENT);
    if (saved) {
      const found = findFolder(saved);
      if (found) return found;
    }
    return folders.length === 1 ? folders[0] : undefined;
  }

  /** Opening a file from another repo by hand moves you into that repo. */
  followActiveEditor() {
    const uri = vscode.window.activeTextEditor?.document.uri;
    const folder = uri && vscode.workspace.getWorkspaceFolder(uri);
    if (folder) void this.context.workspaceState.update(CURRENT, folder.uri.fsPath);
    this.showStatus();
  }

  showStatus() {
    const folder = this.current();
    this.status.text = `$(repo) ${folder?.name ?? "Jump"}`;
    this.status.show();
  }

  /**
   * What the popup lists: repos open in this window first, then every other
   * known repo. The folder most repos share (like ~/repos) is left out of each
   * row; only repos kept somewhere else say where they are.
   */
  async listRepos(): Promise<{ rows: RepoRow[]; sharedFolder?: string }> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const inWindow = folders.map((f) => ({ name: f.name, path: f.uri.fsPath }));
    const known = [...(await this.projectManagerRepos()), ...(await scanRepoFolders())];
    const current = this.current();
    const currentKey = current && folderKey(current.uri.fsPath);

    const entries = buildList(inWindow, known);
    const shared = sharedParent(entries.map((e) => e.repo.path));
    const rows = entries.map(({ repo, inWindow }) => {
      const isCurrent = folderKey(repo.path) === currentKey;
      return {
        repo,
        inWindow,
        isCurrent,
        tabs: inWindow ? this.tabCount(repo.path, isCurrent) : 0,
        where: isDirectlyIn(repo.path, shared) ? undefined : shortPath(path.dirname(repo.path)),
      };
    });
    // The shared folder spelled for people (shared itself is lowercased on Windows).
    const sharedRow = entries.find((e) => isDirectlyIn(e.repo.path, shared));
    return { rows, sharedFolder: sharedRow && shortPath(path.dirname(sharedRow.repo.path)) };
  }

  /** Tabs open now for the current repo, or the tabs saved when you left another one. */
  private tabCount(repoPath: string, isCurrent: boolean): number {
    const key = folderKey(repoPath);
    if (!isCurrent) return this.context.globalState.get<Record<string, SavedTabs>>(TABS, {})[key]?.uris.length ?? 0;
    return openTabUris().filter((text) => {
      const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.parse(text));
      return folder && folderKey(folder.uri.fsPath) === key;
    }).length;
  }

  async jumpTo(repo: Repo) {
    let folder = findFolder(repo.path);
    if (!folder) {
      // Save tabs and the target first: adding the folder may restart this extension,
      // and finishPending then completes the jump.
      await this.saveTabs();
      await this.context.globalState.update(PENDING, { path: repo.path, at: Date.now() } satisfies Pending);
      const added = waitForFolder(repo.path);
      const count = vscode.workspace.workspaceFolders?.length ?? 0;
      if (!vscode.workspace.updateWorkspaceFolders(count, 0, { uri: vscode.Uri.file(repo.path) })) {
        await this.context.globalState.update(PENDING, undefined);
        vscode.window.showErrorMessage(`Jump: couldn't add ${repo.path} to the window.`);
        return;
      }
      folder = await added;
      await this.context.globalState.update(PENDING, undefined);
      if (!folder) return;
    }
    await this.switchTo(folder);
  }

  /** Finishes a jump that restarted the extension. Ignores one older than a minute. */
  async finishPending() {
    const pending = this.context.globalState.get<Pending>(PENDING);
    if (!pending) return;
    await this.context.globalState.update(PENDING, undefined);
    const folder = Date.now() - pending.at < 60_000 && findFolder(pending.path);
    // Tabs were saved before the restart. Saving again here would overwrite
    // them with this new window's tabs, which may be none.
    if (folder) await this.switchTo(folder, false);
  }

  private async switchTo(folder: vscode.WorkspaceFolder, save = true) {
    if (save) await this.saveTabs();
    await closeTabsOutside(folder);
    // A file from the repo always ends up in front: other extensions, like Run,
    // decide which repo you're in from the file in front.
    const inFront = (await this.restoreTabs(folder)) || (await openLandingFile(folder));
    await this.context.workspaceState.update(CURRENT, folder.uri.fsPath);
    this.showStatus();
    await tryCommand("workbench.action.closePanel");
    await tryCommand("workbench.files.action.collapseExplorerFolders");
    // With a file open, the Explorer follows it by itself. Without one, show the repo there.
    if (!inFront) await tryCommand("revealInExplorer", folder.uri);
  }

  /** Remembers the open tabs of every repo in the window, including ones with none open. */
  private async saveTabs() {
    const all = { ...this.context.globalState.get<Record<string, SavedTabs>>(TABS, {}) };
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      all[folderKey(folder.uri.fsPath)] = { uris: [] };
    }
    for (const tab of vscode.window.tabGroups.all.flatMap((g) => g.tabs)) {
      const uri = tabUri(tab);
      const folder = uri && vscode.workspace.getWorkspaceFolder(uri);
      if (!uri || !folder) continue;
      const saved = all[folderKey(folder.uri.fsPath)];
      if (!saved.uris.includes(uri.toString())) saved.uris.push(uri.toString());
      if (tab.isActive && tab.group.isActive) saved.active = uri.toString();
    }
    await this.context.globalState.update(TABS, all);
  }

  /** Reopens the repo's saved tabs. Returns whether a file ended up in front. */
  private async restoreTabs(folder: vscode.WorkspaceFolder): Promise<boolean> {
    const saved = this.context.globalState.get<Record<string, SavedTabs>>(TABS, {})[folderKey(folder.uri.fsPath)];
    if (!saved || saved.uris.length === 0) return false;
    const open = new Set(openTabUris());
    for (const text of saved.uris) {
      if (open.has(text) || text === saved.active) continue;
      await openIfExists(vscode.Uri.parse(text), true);
    }
    const front = saved.active ?? saved.uris[saved.uris.length - 1];
    return openIfExists(vscode.Uri.parse(front), false);
  }

  /** Opens the Search view limited to the current repo. Clear "files to include" to search all. */
  async search() {
    const folder = this.current();
    const count = vscode.workspace.workspaceFolders?.length ?? 0;
    const filesToInclude = folder ? searchInclude(folder.name, count) : "";
    await vscode.commands.executeCommand("workbench.action.findInFiles", { filesToInclude });
  }

  /**
   * A file picker for the current repo. With one folder in the window, VS Code's
   * own Quick Open is already limited to it, so that is used instead.
   */
  async files() {
    const folder = this.current();
    const rg = await findRipgrep();
    if (!folder || (vscode.workspace.workspaceFolders?.length ?? 0) < 2 || !rg) {
      await vscode.commands.executeCommand("workbench.action.quickOpen");
      return;
    }
    type Item = vscode.QuickPickItem & { uri: vscode.Uri };
    const pick = vscode.window.createQuickPick<Item>();
    pick.placeholder = `Files in ${folder.name}`;
    pick.matchOnDescription = true;
    pick.busy = true;
    pick.show();
    pick.onDidHide(() => pick.dispose());
    pick.onDidAccept(() => {
      const item = pick.selectedItems[0];
      pick.hide();
      if (item) void vscode.commands.executeCommand("vscode.open", item.uri);
    });
    try {
      const paths = await listFiles(rg, folder);
      pick.items = paths.map((rel) => ({
        label: path.posix.basename(rel),
        description: path.posix.dirname(rel) === "." ? "" : path.posix.dirname(rel),
        uri: vscode.Uri.joinPath(folder.uri, rel),
      }));
    } catch (err) {
      pick.hide();
      vscode.window.showErrorMessage(`Jump: couldn't list files: ${(err as Error).message}`);
    }
    pick.busy = false;
  }

  /** Project Manager's saved projects, if it is installed. */
  private async projectManagerRepos(): Promise<Repo[]> {
    const custom = vscode.workspace.getConfiguration("projectManager").get<string>("projectsLocation");
    const dir = custom
      ? expandHome(custom)
      : path.join(path.dirname(this.context.globalStorageUri.fsPath), "alefragnani.project-manager");
    try {
      return parseProjectManager(await fs.readFile(path.join(dir, "projects.json"), "utf8"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        vscode.window.showWarningMessage(`Jump: couldn't read Project Manager's list: ${(err as Error).message}`);
      }
      return [];
    }
  }
}

/** Every git repo directly inside the folders in the jump.repoFolders setting. */
async function scanRepoFolders(): Promise<Repo[]> {
  const roots = vscode.workspace.getConfiguration("jump").get<string[]>("repoFolders", []);
  const repos: Repo[] = [];
  for (const root of roots.map((r) => expandHome(r))) {
    let names: string[];
    try {
      names = (await fs.readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      continue; // A missing folder is fine: the setting is shared across machines.
    }
    for (const name of names) {
      // .git is a folder in a normal clone and a file in a worktree.
      const isRepo = await fs.stat(path.join(root, name, ".git")).then(() => true, () => false);
      if (isRepo) repos.push({ name, path: path.join(root, name) });
    }
  }
  return repos;
}

/** Shows a path under the home folder as ~/..., to keep picker rows short. */
function shortPath(p: string): string {
  const home = os.homedir();
  return folderKey(p).startsWith(folderKey(home) + "/") ? "~" + p.slice(home.length).replace(/\\/g, "/") : p;
}

function findFolder(p: string): vscode.WorkspaceFolder | undefined {
  const key = folderKey(p);
  return vscode.workspace.workspaceFolders?.find((f) => folderKey(f.uri.fsPath) === key);
}

/** Resolves once the folder is in the window, or with undefined after 10 seconds. */
function waitForFolder(p: string): Promise<vscode.WorkspaceFolder | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      listener.dispose();
      resolve(undefined);
    }, 10_000);
    const listener = vscode.workspace.onDidChangeWorkspaceFolders(() => {
      const folder = findFolder(p);
      if (!folder) return;
      clearTimeout(timer);
      listener.dispose();
      resolve(folder);
    });
  });
}

/** The file a tab shows. Undefined for tabs that aren't files, like terminals and Run's panel. */
function tabUri(tab: vscode.Tab): vscode.Uri | undefined {
  const input = tab.input;
  let uri: vscode.Uri | undefined;
  if (input instanceof vscode.TabInputText) uri = input.uri;
  else if (input instanceof vscode.TabInputTextDiff) uri = input.modified;
  else if (input instanceof vscode.TabInputCustom) uri = input.uri;
  else if (input instanceof vscode.TabInputNotebook) uri = input.uri;
  return uri?.scheme === "file" ? uri : undefined;
}

function openTabUris(): string[] {
  return vscode.window.tabGroups.all
    .flatMap((g) => g.tabs)
    .map(tabUri)
    .filter((u): u is vscode.Uri => !!u)
    .map((u) => u.toString());
}

/**
 * Closes tabs of files from other repos in the window. Leaves tabs with unsaved
 * changes, and files from outside the window, where they are.
 */
async function closeTabsOutside(target: vscode.WorkspaceFolder) {
  const targetKey = folderKey(target.uri.fsPath);
  const toClose = vscode.window.tabGroups.all
    .flatMap((g) => g.tabs)
    .filter((tab) => {
      const uri = tabUri(tab);
      const folder = uri && vscode.workspace.getWorkspaceFolder(uri);
      return folder && folderKey(folder.uri.fsPath) !== targetKey && !tab.isDirty;
    });
  if (toClose.length) await vscode.window.tabGroups.close(toClose, true);
}

/**
 * Opens the repo's README, or its first file, as a preview tab: the next file
 * you open replaces it, so it doesn't pile up. Returns whether one opened.
 */
async function openLandingFile(folder: vscode.WorkspaceFolder): Promise<boolean> {
  let names: string[];
  try {
    names = (await fs.readdir(folder.uri.fsPath, { withFileTypes: true })).filter((d) => d.isFile()).map((d) => d.name);
  } catch {
    return false;
  }
  const name = pickLandingFile(names);
  if (!name) return false;
  try {
    await vscode.commands.executeCommand("vscode.open", vscode.Uri.joinPath(folder.uri, name), { preview: true });
    return true;
  } catch {
    return false;
  }
}

/** Opens a saved tab. Skips files deleted since. Returns whether it opened. */
async function openIfExists(uri: vscode.Uri, inBackground: boolean): Promise<boolean> {
  try {
    await fs.stat(uri.fsPath);
    await vscode.commands.executeCommand("vscode.open", uri, { preview: false, preserveFocus: inBackground });
    return true;
  } catch {
    return false;
  }
}

/** Runs a VS Code command, ignoring failures, such as the Explorer being hidden. */
async function tryCommand(command: string, ...args: unknown[]) {
  try {
    await vscode.commands.executeCommand(command, ...args);
  } catch {
    // Nothing to do: these are only for looks.
  }
}

/** VS Code's own copy of ripgrep. Its folder has moved between releases, so a few are tried. */
async function findRipgrep(): Promise<string | undefined> {
  const exe = process.platform === "win32" ? "rg.exe" : "rg";
  const platformDir = `${process.platform}-${process.arch}`;
  const app = vscode.env.appRoot;
  const candidates = [
    path.join(app, "node_modules.asar.unpacked", "@vscode", "ripgrep-universal", "bin", platformDir, exe),
    path.join(app, "node_modules", "@vscode", "ripgrep-universal", "bin", platformDir, exe),
    path.join(app, "node_modules.asar.unpacked", "@vscode", "ripgrep", "bin", exe),
    path.join(app, "node_modules", "@vscode", "ripgrep", "bin", exe),
  ];
  for (const candidate of candidates) {
    if (await fs.stat(candidate).then(() => true, () => false)) return candidate;
  }
  return undefined;
}

/**
 * The repo's files, relative and with forward slashes. Like Quick Open, it skips
 * .gitignore'd files and anything in the files.exclude and search.exclude settings.
 */
function listFiles(rg: string, folder: vscode.WorkspaceFolder): Promise<string[]> {
  const excludes = [
    "**/.git",
    ...excludePatterns(vscode.workspace.getConfiguration("files", folder.uri).get("exclude")),
    ...excludePatterns(vscode.workspace.getConfiguration("search", folder.uri).get("exclude")),
  ];
  const args = ["--files", "--hidden", ...excludes.flatMap((g) => ["--glob", `!${g}`])];
  return new Promise((resolve, reject) => {
    execFile(rg, args, { cwd: folder.uri.fsPath, maxBuffer: 256 * 1024 * 1024 }, (err, stdout) => {
      // ripgrep exits with 1 when it finds no files, which isn't an error here.
      if (err && (err as { code?: number }).code !== 1) return reject(err);
      resolve(stdout.split(/\r?\n/).filter(Boolean).map((p) => p.replace(/\\/g, "/")).sort());
    });
  });
}
