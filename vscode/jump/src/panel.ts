// The popup: a webview tab that lists repos with letter hints, styled like the Run popup.
// The extension works out what to show (this file). The webview draws it and handles
// moving around and filtering (media/jump.js), and sends back the row to jump to.
import * as vscode from "vscode";
import * as os from "os";
import type { Jumper, RepoRow } from "./extension";
import { assignLetters } from "./repos";

export const VIEW_TYPE = "jump.panel";

// q closes and j/k move, so they are never row hints.
const RESERVED = "qjk";
/** The avatar colors herdr's sidebar and the Run popup use, so a repo looks the same in all three. */
const AVATAR_COLORS = ["#22a99a", "#e3814f", "#5b8def", "#8b7cf6", "#3fae6a", "#d9649a"];
/** herdr's own hint letters for spaces, by name. Used for open repos of the same name. */
const HINTS_FILE = vscode.Uri.file(os.homedir() + "/.config/herdr-app/hints.json");

/** What a webview row needs to draw itself. */
type RowView = {
  open: boolean;
  hint: string;
  pinned: boolean;
  name: string;
  color: string;
  current: boolean;
  tabs: number;
  where?: string;
};

export class JumpPanel {
  private panel: vscode.WebviewPanel | undefined;
  /** The rows last sent to the webview, so a row number it sends back finds its repo. */
  private rows: RepoRow[] = [];

  constructor(private context: vscode.ExtensionContext, private jumper: Jumper) {}

  /** Opens the popup, or brings it forward. */
  async open() {
    if (this.panel) this.panel.reveal(vscode.ViewColumn.Active, false);
    else this.create();
    this.panel?.webview.postMessage({ type: "reset" });
    await this.render();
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
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, "Jump", { viewColumn: vscode.ViewColumn.Active, preserveFocus: false }, {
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
<link rel="stylesheet" href="${web.asWebviewUri(vscode.Uri.joinPath(media, "jump.css"))}">
</head>
<body>
<div id="app"></div>
<script nonce="${nonce}" src="${web.asWebviewUri(vscode.Uri.joinPath(media, "jump.js"))}"></script>
</body>
</html>`;
    panel.onDidDispose(() => (this.panel = undefined));
    web.onDidReceiveMessage((m) => this.onMessage(m));
  }

  private async render() {
    if (!this.panel) return;
    const [{ rows, sharedFolder }, spaceHints] = await Promise.all([this.jumper.listRepos(), readSpaceHints()]);
    this.rows = rows;

    // Open repos get single letters first, so the ones you switch between most
    // are one key away. Other repos share what's left, as pairs when needed.
    const open = rows.filter((r) => r.inWindow);
    const wanted = open.map((r) => spaceHints[r.repo.name.toLowerCase()]);
    const openHints = assignLetters(open.length, RESERVED, wanted);
    const otherHints = assignLetters(rows.length - open.length, RESERVED + openHints.join(""));

    const view: RowView[] = rows.map((r, i) => {
      const hint = r.inWindow ? openHints[i] : otherHints[i - open.length];
      const want = r.inWindow ? wanted[i] : undefined;
      return {
        open: r.inWindow,
        hint,
        pinned: !!want && hint === want.toLowerCase(),
        name: r.repo.name,
        color: AVATAR_COLORS[hash(r.repo.name) % AVATAR_COLORS.length],
        current: r.isCurrent,
        tabs: r.tabs,
        where: r.where,
      };
    });
    this.panel.webview.postMessage({ type: "render", rows: view, sharedFolder });
  }

  private async onMessage(m: { type: string; at?: number }) {
    if (m.type === "close") return this.close();
    if (m.type !== "go" || m.at == null) return;
    const row = this.rows[m.at];
    if (!row) return;
    // Close first, so the popup tab isn't in front when the repo's files open.
    this.close();
    await this.jumper.jumpTo(row.repo);
  }
}

/** herdr's space hint letters, by lowercased name, so "Logos" matches a folder called "logos". */
async function readSpaceHints(): Promise<Record<string, string>> {
  try {
    const json = JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(HINTS_FILE)));
    const spaces = json?.spaces && typeof json.spaces === "object" ? json.spaces : {};
    return Object.fromEntries(Object.entries(spaces).map(([name, hint]) => [name.toLowerCase(), String(hint)]));
  } catch {
    return {};
  }
}

/** A small stable number from a name, to pick the same avatar color every time. */
function hash(s: string) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}
