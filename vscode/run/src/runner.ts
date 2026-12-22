// Starts, stops and tracks the processes. Each one runs as a VS Code task, which gives it a
// real terminal, its pid and its exit code, and keeps its output after it ends.
import * as vscode from "vscode";
import { execFile } from "child_process";
import { Proc } from "./procs";

export const TASK_TYPE = "run";
const STOP_WAIT_MS = 10000;
const SHELL_CACHE_MS = 24 * 3600 * 1000;

/** What we know about one process, by its key ("<repo>/<name>"). */
type Entry = {
  execution: vscode.TaskExecution;
  name: string;
  pid: number | null;
  live: boolean;
  exitCode: number | null;
  /** We stopped it, so its exit is not a crash. */
  stopped: boolean;
};

export type ProcState = {
  state: "stopped" | "running" | "exited";
  detail: string;
  busy: string | undefined;
};

export class Runner implements vscode.Disposable {
  private entries = new Map<string, Entry>();
  /** "starting" | "stopping" | "restarting" | "won't stop", by key. */
  private busy = new Map<string, string>();
  private changed = new vscode.EventEmitter<void>();
  private ended = new vscode.EventEmitter<string>();
  private subs: vscode.Disposable[] = [];
  readonly onDidChange = this.changed.event;

  constructor(private state: vscode.Memento) {
    // Tasks that VS Code brought back after a window reload. Their pid is unknown.
    for (const execution of vscode.tasks.taskExecutions) {
      const def = execution.task.definition;
      if (def.type === TASK_TYPE) this.entries.set(def.key, { execution, name: def.name, pid: null, live: true, exitCode: null, stopped: false });
    }
    this.subs.push(
      vscode.tasks.onDidStartTaskProcess((e) => {
        const def = e.execution.task.definition;
        if (def.type !== TASK_TYPE) return;
        this.entries.set(def.key, { execution: e.execution, name: def.name, pid: e.processId, live: true, exitCode: null, stopped: false });
        this.changed.fire();
      }),
      vscode.tasks.onDidEndTaskProcess((e) => this.finish(e.execution, e.exitCode ?? null)),
      // A task can end without a process end event (it failed to start, say). Treat it the same.
      vscode.tasks.onDidEndTask((e) => this.finish(e.execution, null)),
    );
  }

  private finish(execution: vscode.TaskExecution, exitCode: number | null) {
    const def = execution.task.definition;
    if (def.type !== TASK_TYPE) return;
    const entry = this.entries.get(def.key);
    if (!entry || entry.execution !== execution || !entry.live) return;
    entry.live = false;
    entry.exitCode = exitCode;
    // Something died on its own. Say so, with a way back to the list.
    if (!entry.stopped) {
      const open = "Open Run";
      vscode.window
        .showErrorMessage(`${entry.name} exited ${exitCode ?? "?"}. Open Run to see its output or restart it.`, open)
        .then((choice) => choice === open && vscode.commands.executeCommand("run.open"));
    }
    this.ended.fire(def.key);
    this.changed.fire();
  }

  /** The status line a row shows. */
  stateOf(key: string): ProcState {
    const entry = this.entries.get(key);
    const busy = this.busy.get(key);
    let state: ProcState["state"] = "stopped";
    let detail = "not started";
    if (entry?.live) {
      state = "running";
      detail = `running · pid ${entry.pid ?? "?"}`;
    } else if (entry) {
      state = "exited";
      detail = `exited ${entry.exitCode ?? "?"}${entry.stopped ? " (stopped)" : ""}`;
    }
    return { state, detail: busy ?? detail, busy };
  }

  isBusy(key: string) {
    return this.busy.has(key);
  }

  private setBusy(key: string, what: string | null) {
    if (what) this.busy.set(key, what);
    else this.busy.delete(key);
    this.changed.fire();
  }

  /** Starts the process. An error comes back as text for the popup's note line. */
  async start(key: string, folder: vscode.WorkspaceFolder, root: vscode.Uri, p: Proc): Promise<string | null> {
    this.setBusy(key, "starting");
    try {
      const cwd = vscode.Uri.joinPath(root, p.cwd).fsPath;
      // A command string goes through the shell. A list (mprocs' `cmd`) is run directly.
      const argv = Array.isArray(p.cmd) ? p.cmd : [...(await this.findShell()), p.cmd];
      // The env entries are merged into VS Code's own environment, the same as a
      // shell prefix would do, without having to quote anything.
      const run = new vscode.ProcessExecution(argv[0], argv.slice(1), { cwd, env: p.env ?? undefined });
      const task = new vscode.Task({ type: TASK_TYPE, key, name: p.name }, folder, p.name, TASK_TYPE, run);
      // Runs in the background. The terminal stays after the process ends, so its output can be read.
      task.presentationOptions = {
        reveal: vscode.TaskRevealKind.Never,
        focus: false,
        panel: vscode.TaskPanelKind.Dedicated,
        clear: true,
        echo: false,
        showReuseMessage: false,
        close: false,
      };
      await vscode.tasks.executeTask(task);
      return null;
    } catch (e) {
      return `start ${p.name}: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      this.setBusy(key, null);
    }
  }

  /** Stops the process and waits for it to end. True once it has. */
  async stop(key: string): Promise<boolean> {
    const entry = this.entries.get(key);
    if (!entry?.live) return false;
    if (!this.busy.has(key)) this.setBusy(key, "stopping");
    entry.stopped = true;
    const gone = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { sub.dispose(); resolve(false); }, STOP_WAIT_MS);
      const sub = this.ended.event((k) => {
        if (k !== key) return;
        clearTimeout(timer);
        sub.dispose();
        resolve(true);
      });
    });
    entry.execution.terminate();
    const ok = await gone;
    this.setBusy(key, ok ? null : "won't stop");
    return ok;
  }

  async restart(key: string, folder: vscode.WorkspaceFolder, root: vscode.Uri, p: Proc): Promise<string | null> {
    if (this.entries.get(key)?.live) {
      this.setBusy(key, "restarting");
      if (!(await this.stop(key))) return null;
    }
    return this.start(key, folder, root, p);
  }

  /**
   * The terminal a process runs in. Matched by pid, which is exact. A task brought back
   * after a reload has no pid, so then by the terminal's name.
   */
  async terminalOf(key: string): Promise<vscode.Terminal | undefined> {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.pid != null) {
      for (const t of vscode.window.terminals) if ((await t.processId) === entry.pid) return t;
    }
    return vscode.window.terminals.find((t) => t.name === entry.name || t.name === `${TASK_TYPE}: ${entry.name}`);
  }

  /**
   * Stops every running process whose repo no open folder is in, after a folder was closed.
   * `open` holds repoKey() of each workspace folder still open.
   */
  stopOrphans(open: string[]) {
    for (const [key, entry] of this.entries) {
      const repo = key.slice(0, key.lastIndexOf("/"));
      const inUse = open.some((dir) => dir === repo || dir.startsWith(repo + "/"));
      if (!inUse && entry.live) {
        entry.stopped = true;
        entry.execution.terminate();
      }
    }
  }

  /**
   * Which shell runs the commands. pwsh when it is installed, otherwise powershell.exe;
   * on mac and linux $SHELL, or sh. Probing starts a process, so the answer is kept a day.
   */
  private async findShell(): Promise<string[]> {
    const cached = this.state.get<{ at: number; argv: string[] }>("shell");
    if (cached && Date.now() - cached.at < SHELL_CACHE_MS && Array.isArray(cached.argv)) return cached.argv;
    let argv: string[];
    if (process.platform === "win32") {
      // -NoProfile: a profile can change folder before the command runs, which breaks relative paths.
      const ok = await new Promise<boolean>((resolve) =>
        execFile("pwsh", ["-NoLogo", "-NoProfile", "-Command", "exit 0"], { windowsHide: true }, (err) => resolve(!err)),
      );
      argv = [ok ? "pwsh" : "powershell.exe", "-NoLogo", "-NoProfile", "-Command"];
    } else {
      argv = [process.env.SHELL || "sh", "-c"];
    }
    await this.state.update("shell", { at: Date.now(), argv });
    return argv;
  }

  dispose() {
    this.subs.forEach((s) => s.dispose());
    this.changed.dispose();
    this.ended.dispose();
  }
}
