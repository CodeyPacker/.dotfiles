// Run: mprocs inside VS Code. Put an mprocs.yaml, herdr.procs.json or run.procs.json in a
// repo and ctrl-shift-r opens a popup that starts, stops, restarts and shows each declared
// process with single keys. The same keys as the Run mod for the Herdr app.
import * as vscode from "vscode";
import { FILES, repoKey } from "./procs";
import { RunPanel } from "./panel";
import { Runner } from "./runner";

export function activate(context: vscode.ExtensionContext) {
  const runner = new Runner(context.globalState);
  const panel = new RunPanel(context, runner);

  // The folder the person is in, listed first. It follows whichever they used last: a file
  // they opened, or a terminal they switched to or ran a command in (a `cd` counts).
  // The popup is a tab, so while it has focus no file or terminal is active, which is
  // why this is remembered rather than read when the popup opens.
  let lastFolder = folderOf(vscode.window.activeTextEditor) ?? terminalFolder(vscode.window.activeTerminal);
  const follow = (folder: vscode.WorkspaceFolder | undefined) => {
    if (folder) lastFolder = folder;
  };

  context.subscriptions.push(
    runner,
    vscode.window.onDidChangeActiveTextEditor((editor) => follow(folderOf(editor))),
    // Going back from a terminal to the same file changes no active editor, but moving the cursor does.
    vscode.window.onDidChangeTextEditorSelection((e) => follow(folderOf(e.textEditor))),
    vscode.window.onDidChangeActiveTerminal((t) => follow(terminalFolder(t))),
    // Shell integration learns a terminal's folder after it starts, and again after each command.
    vscode.window.onDidChangeTerminalShellIntegration((e) => {
      if (e.terminal === vscode.window.activeTerminal) follow(terminalFolder(e.terminal));
    }),
    vscode.window.onDidEndTerminalShellExecution((e) => {
      if (e.terminal === vscode.window.activeTerminal) follow(terminalFolder(e.terminal));
    }),
    // The file stays "active" while a terminal has focus, so the last one used wins, not the file.
    vscode.commands.registerCommand("run.open", () => panel.open(lastFolder ?? folderOf(vscode.window.activeTextEditor))),
    vscode.commands.registerCommand("run.down", () => panel.move(1)),
    vscode.commands.registerCommand("run.up", () => panel.move(-1)),
    // A folder that leaves the workspace takes its processes with it.
    // A process keeps running while any open folder is still in its repo.
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      runner.stopOrphans((vscode.workspace.workspaceFolders ?? []).map((f) => repoKey(f.uri.fsPath)));
      panel.reload();
    }),
    // Edits to the file show up while the popup is open.
    watch(`**/{${FILES.join(",")}}`, () => panel.reload()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("run")) panel.reload();
    }),
  );
}

export function deactivate() {}

function folderOf(editor: vscode.TextEditor | undefined) {
  return editor ? vscode.workspace.getWorkspaceFolder(editor.document.uri) : undefined;
}

/**
 * The workspace folder a terminal is in. Shell integration knows its current folder;
 * without it, the folder it was started in is the best guess.
 */
function terminalFolder(t: vscode.Terminal | undefined): vscode.WorkspaceFolder | undefined {
  if (!t) return undefined;
  const opts = t.creationOptions as vscode.TerminalOptions;
  const start = typeof opts.cwd === "string" ? vscode.Uri.file(opts.cwd) : opts.cwd;
  const cwd = t.shellIntegration?.cwd ?? start;
  return cwd ? vscode.workspace.getWorkspaceFolder(cwd) : undefined;
}

function watch(glob: string, changed: () => void): vscode.Disposable {
  const w = vscode.workspace.createFileSystemWatcher(glob);
  w.onDidChange(changed);
  w.onDidCreate(changed);
  w.onDidDelete(changed);
  return w;
}
