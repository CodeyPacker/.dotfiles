// The popup: a webview tab that lists each workspace folder's processes with letter hints.
// The extension works out what to show (this file). The webview draws it and handles
// moving around (media/run.js), and sends the keys that do something back here.
import * as vscode from "vscode";
import * as os from "os";
import { FILES, Proc, assignLetters, parseFile, repoKey } from "./procs";
import { Runner } from "./runner";

export const VIEW_TYPE = "run.panel";

/** The shortcut ids and the key each one starts with. The person can change them in settings. */
const SHORTCUT_IDS = ["start", "stop", "restart", "up", "stopall", "keep"] as const;
type ShortcutId = (typeof SHORTCUT_IDS)[number];
const DEFAULT_KEYS: Record<ShortcutId, string> = { start: "s", stop: "x", restart: "r", up: "u", stopall: "shift-x", keep: "o" };
// These move or close, so they can never be row hints. Each shortcut's own letter is kept out too.
const RESERVED = "qjk";
/** The avatar colors herdr's sidebar uses, so a folder looks the same in both. */
const AVATAR_COLORS = ["#22a99a", "#e3814f", "#5b8def", "#8b7cf6", "#3fae6a", "#d9649a"];
/** herdr's own hint letters for spaces, by name. Used for folders of the same name. */
const HINTS_FILE = vscode.Uri.file(os.homedir() + "/.config/herdr-app/hints.json");

/** `file` is which of FILES was found. None when nothing was. */
type Config = { root: vscode.Uri | null; file?: string; procs: Proc[] | null; error?: string };

type SpaceRow = { kind: "space"; folder: vscode.WorkspaceFolder; cfg: Config | undefined };
type ProcRow = { kind: "proc"; folder: vscode.WorkspaceFolder; cfg: Config; p: Proc; key: string };
type Row = SpaceRow | ProcRow;

/** What a webview row needs to draw itself. */
type RowView = {
  kind: "space" | "proc";
  id: string;
  hint: string;
  pinned: boolean;
  name: string;
  // space rows
  color?: string;
  note?: string;
  empty?: string;
  error?: boolean;
  // process rows
  state?: string;
  detail?: string;
};

export class RunPanel {
  private panel: vscode.WebviewPanel | undefined;
  private configs = new Map<string, Config>();
  private spaceHints: Record<string, string> = {};
  /** The folder the person was in when the popup opened. */
  private activeFolder: vscode.WorkspaceFolder | undefined;
  private note = "";
  private rows: Row[] = [];

  constructor(private context: vscode.ExtensionContext, private runner: Runner) {
    context.subscriptions.push(runner.onDidChange(() => this.render()));
  }

  /** Opens the popup, or brings it forward. `folder` is the one the person is working in. */
  async open(folder: vscode.WorkspaceFolder | undefined) {
    this.activeFolder = folder;
    this.note = "";
    if (this.panel) this.panel.reveal(vscode.ViewColumn.Active, false);
    else this.create();
    // The order may have changed, so start again on the first process of the folder you are in.
    this.panel?.webview.postMessage({ type: "reset" });
    await this.reload();
  }

  close() {
    this.panel?.dispose();
  }

  /** Moves the selection, for ctrl-n and ctrl-p, which VS Code would take otherwise. */
  move(step: 1 | -1) {
    this.panel?.webview.postMessage({ type: "move", step });
  }

  private create() {
    const media = vscode.Uri.joinPath(this.context.extensionUri, "media");
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, "Run", { viewColumn: vscode.ViewColumn.Active, preserveFocus: false }, {
      enableScripts: true,
      localResourceRoots: [media],
    });
    this.panel = panel;
    const web = panel.webview;
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    web.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${web.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${web.asWebviewUri(vscode.Uri.joinPath(media, "run.css"))}">
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${web.asWebviewUri(vscode.Uri.joinPath(media, "run.js"))}"></script>
</body>
</html>`;
    panel.onDidDispose(() => (this.panel = undefined));
    web.onDidReceiveMessage((m) => this.onMessage(m));
  }

  /** Reads the file that lists what to run for every open folder, and the person's own hint letters. */
  async reload() {
    await Promise.all([
      ...(vscode.workspace.workspaceFolders ?? []).map(async (f) => this.configs.set(f.uri.toString(), await findConfig(f.uri))),
      readSpaceHints().then((h) => (this.spaceHints = h)),
    ]);
    this.render();
  }

  /**
   * Every open folder, in this order: the one you are in, then folders that have
   * something to run, then the rest. Each group keeps the workspace's own order.
   */
  private orderedFolders(): vscode.WorkspaceFolder[] {
    const active = this.activeFolder?.uri.toString();
    const rank = (f: vscode.WorkspaceFolder) => {
      if (f.uri.toString() === active) return 0;
      return this.configs.get(f.uri.toString())?.procs?.length ? 1 : 2;
    };
    // Array.sort keeps equal items in their order, so the workspace order holds inside each group.
    return [...(vscode.workspace.workspaceFolders ?? [])].sort((a, b) => rank(a) - rank(b));
  }

  private shortcuts(): Record<ShortcutId, string> {
    const chosen = vscode.workspace.getConfiguration("run").get<Record<string, string>>("shortcuts") ?? {};
    const out = { ...DEFAULT_KEYS };
    for (const id of SHORTCUT_IDS) if (typeof chosen[id] === "string") out[id] = chosen[id].trim().toLowerCase();
    return out;
  }

  /** Every row in order: a header per folder, then its processes. */
  private buildRows(): Row[] {
    const rows: Row[] = [];
    for (const folder of this.orderedFolders()) {
      const cfg = this.configs.get(folder.uri.toString());
      rows.push({ kind: "space", folder, cfg });
      if (!cfg?.procs || !cfg.root) continue;
      const repo = repoKey(cfg.root.fsPath);
      for (const p of cfg.procs) rows.push({ kind: "proc", folder, cfg, p, key: `${repo}/${p.name}` });
    }
    return rows;
  }

  private render() {
    if (!this.panel) return;
    const keys = this.shortcuts();
    const rows = (this.rows = this.buildRows());
    const reserved = RESERVED + Object.values(keys).filter((k) => /^[a-z]$/.test(k)).join("");
    const wanted = rows.map((r) => (r.kind === "space" ? this.spaceHints[r.folder.name] : r.p.key));
    const hints = assignLetters(rows.length, reserved, wanted);
    const folders = vscode.workspace.workspaceFolders ?? [];
    const upKey = keys.up;

    const view: RowView[] = rows.map((r, i) => {
      const hint = hints[i];
      const pinned = !!wanted[i] && hint === String(wanted[i]).toLowerCase();
      if (r.kind === "proc") {
        const s = this.runner.stateOf(r.key);
        return { kind: "proc", id: r.key, hint, pinned, name: r.p.name, state: s.busy ? "working" : s.state, detail: s.detail };
      }
      const cfg = r.cfg;
      const mine = rows.filter((x): x is ProcRow => x.kind === "proc" && x.folder === r.folder);
      const running = mine.filter((x) => this.runner.stateOf(x.key).state === "running").length;
      const auto = (cfg?.procs ?? []).filter((p) => p.autostart).length;
      let empty: string | undefined;
      if (cfg && !cfg.procs) empty = cfg.error ?? `nothing to run in ${tidy(cfg.root?.fsPath ?? r.folder.uri.fsPath)}`;
      else if (cfg?.procs && !running && auto) empty = upKey ? `nothing running · ${upKey} starts ${auto}` : "nothing running";
      else if (cfg?.procs?.length === 0) empty = `${cfg.file} declares no procs`;
      // Folders with the same name show where they are, so they can be told apart.
      const twin = folders.some((f) => f !== r.folder && f.name === r.folder.name);
      return {
        kind: "space", id: r.folder.uri.toString(), hint, pinned, name: r.folder.name,
        color: AVATAR_COLORS[hash(r.folder.name) % AVATAR_COLORS.length],
        note: twin ? tidy(r.folder.uri.fsPath) : "", empty, error: !!cfg?.error,
      };
    });

    const show = vscode.workspace.getConfiguration("run").get<boolean>("showHints", true);
    // Off: rows have no letter badge, and typing a letter does not select a row.
    const letters = vscode.workspace.getConfiguration("run").get<boolean>("showLetters", true);
    // A shortcut that is turned off is not listed.
    const hint = (id: ShortcutId, what: string): [string, string][] => (keys[id] ? [[keys[id], what]] : []);
    const legend: [string, string][] = show
      ? [["j/k", "move"], ...hint("start", "start"), ...hint("stop", "stop"), ...hint("restart", "restart"), ...hint("up", "up all"),
        ["enter", "peek"], [",", "settings"], ["esc", "close"]]
      : [];

    this.panel.webview.postMessage({
      type: "render",
      rows: view,
      shortcuts: keys,
      letters,
      legend,
      note: this.note,
      empty: folders.length ? "" : "no folder open",
    });
  }

  private async onMessage(m: { type: string; id?: string; at?: number }) {
    const row = m.at != null ? this.rows[m.at] : undefined;
    const proc = row?.kind === "proc" ? row : undefined;
    this.note = "";
    switch (m.type) {
      case "close":
        return this.close();
      case "settings":
        return vscode.commands.executeCommand("workbench.action.openSettings", "@ext:codyp.run");
      case "peek":
        return this.peek(proc);
      case "up":
        return this.up(row);
      case "stopall":
        return this.stopAll(row);
      case "keep":
        return this.keep(proc);
    }
    // Start, stop and restart need a process row, and are ignored while one is already happening to it.
    if (!proc || this.runner.isBusy(proc.key)) return;
    const root = proc.cfg.root!;
    const state = this.runner.stateOf(proc.key).state;
    if (m.type === "start" && state !== "running") this.note = (await this.runner.start(proc.key, proc.folder, root, proc.p)) ?? "";
    else if (m.type === "stop") await this.runner.stop(proc.key);
    else if (m.type === "restart") this.note = (await this.runner.restart(proc.key, proc.folder, root, proc.p)) ?? "";
    this.render();
  }

  /**
   * Starts every autostart process that is not running, in the selected row's folder.
   * Every open folder is listed, so starting all of them at once would be too much.
   */
  private async up(row: Row | undefined) {
    if (!row) return;
    for (const r of this.buildRows()) {
      if (r.kind !== "proc" || r.folder !== row.folder) continue;
      if (r.p.autostart && this.runner.stateOf(r.key).state !== "running" && !this.runner.isBusy(r.key)) {
        const err = await this.runner.start(r.key, r.folder, r.cfg.root!, r.p);
        if (err) this.note = err;
      }
    }
    this.render();
  }

  /** Asks, then stops everything running in the selected row's folder. */
  private async stopAll(row: Row | undefined) {
    if (!row) return;
    const running = this.buildRows().filter((x): x is ProcRow => x.kind === "proc" && x.folder === row.folder && this.runner.stateOf(x.key).state === "running");
    const n = running.length;
    if (!n) return;
    const stop = "Stop";
    const choice = await vscode.window.showWarningMessage(`Stop ${n} process${n > 1 ? "es" : ""} in ${row.folder.name}?`,
      { modal: true, detail: "Each one is killed. Their output stays until started again." }, stop);
    if (choice !== stop) return;
    await Promise.all(running.map((r) => this.runner.stop(r.key)));
  }

  /** Shows the process output in the terminal panel, focused so it can be typed into. */
  private async peek(proc: ProcRow | undefined) {
    if (!proc) return;
    const terminal = await this.runner.terminalOf(proc.key);
    if (!terminal) {
      this.note = `${proc.p.name} is not running`;
      return this.render();
    }
    // Close first: the popup is an editor tab and would otherwise keep the focus.
    this.close();
    terminal.show(false);
  }

  /** Gives the process's terminal a tab of its own in the editor area. */
  private async keep(proc: ProcRow | undefined) {
    if (!proc) return;
    const terminal = await this.runner.terminalOf(proc.key);
    if (!terminal) {
      this.note = `${proc.p.name} is not running`;
      return this.render();
    }
    this.close();
    terminal.show(false);
    await vscode.commands.executeCommand("workbench.action.terminal.moveToEditor");
  }
}

/**
 * Walks up from the folder, at most 8 levels, until a folder has one of the files in FILES.
 * Within a folder the files are tried in their order, so herdr.procs.json wins over the others.
 */
async function findConfig(start: vscode.Uri): Promise<Config> {
  let dir: vscode.Uri | null = start;
  for (let i = 0; dir && i < 8; i++) {
    for (const file of FILES) {
      let text: string;
      try {
        text = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(dir, file)));
      } catch {
        continue;
      }
      try {
        return { root: dir, file, procs: parseFile(file, text) };
      } catch (e) {
        return { root: dir, file, procs: null, error: `${file}: ${e instanceof Error ? e.message : String(e)}` };
      }
    }
    const up: vscode.Uri = vscode.Uri.joinPath(dir, "..");
    dir = up.path === dir.path ? null : up;
  }
  return { root: start, procs: null };
}

async function readSpaceHints(): Promise<Record<string, string>> {
  try {
    const json = JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(HINTS_FILE)));
    return json?.spaces && typeof json.spaces === "object" ? json.spaces : {};
  } catch {
    return {};
  }
}

/** A path with the home folder shown as "~". */
function tidy(path: string) {
  const home = os.homedir();
  return path.toLowerCase().startsWith(home.toLowerCase()) ? "~" + path.slice(home.length) : path;
}

/** A small stable number from a name, to pick the same avatar color every time. */
function hash(s: string) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}
