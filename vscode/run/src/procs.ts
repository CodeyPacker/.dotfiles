// The parts of Run that need no VS Code: reading the files that list what to run,
// naming a repo, and handing out row letters. Kept apart so the tests can load them with plain node.
import { parse as parseYaml } from "yaml";

/**
 * The files that list what to run, in the order they are looked for. In each folder,
 * from the workspace folder up, the first one found wins.
 *  - herdr.procs.json: the herdr Run mod's file. It comes first because it is the one kept
 *    up to date, while a repo's mprocs.yaml can be old and shared with others.
 *  - mprocs.yaml: mprocs' own config, so a repo set up for mprocs works as it is.
 *  - run.procs.json: this extension's own, in the same format as herdr's.
 */
export const FILES = ["herdr.procs.json", "mprocs.yaml", "run.procs.json"] as const;

export type Proc = {
  name: string;
  /** A string runs through the shell. An array is the program and its arguments, run directly. */
  cmd: string | string[];
  /** Relative to the repo folder. "" means the repo folder itself. */
  cwd: string;
  autostart: boolean;
  /** The row's hint letter, when the person chose one. */
  key: string | null;
  env: Record<string, string> | null;
};

// A process's key is "<repo>/<name>", so a name can't hold a slash. mprocs allows spaces.
const NAME_RE = /^[^/\\\x00-\x1f]+$/;
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Reads the file found, by its name. */
export function parseFile(file: string, text: string, platform: string = process.platform): Proc[] {
  return file === "mprocs.yaml" ? parseMprocs(text, platform) : parseProcs(text);
}

/**
 * Parses herdr.procs.json or run.procs.json and complains early, with the entry that is wrong.
 * Accepts `{ "procs": [...] }` or a bare array.
 */
export function parseProcs(text: string): Proc[] {
  const json = JSON.parse(text);
  const list = Array.isArray(json) ? json : json?.procs;
  if (!Array.isArray(list)) throw new Error('expected { "procs": [...] }');
  const seen = new Set<string>();
  return list.map((p: any, i: number): Proc => {
    if (!p?.name || !p?.cmd) throw new Error(`procs[${i}] needs name and cmd`);
    const name = String(p.name);
    if (!NAME_RE.test(name)) throw new Error(`procs[${i}].name "${name}" can't hold a slash`);
    if (seen.has(name)) throw new Error(`procs[${i}].name "${name}" is used twice`);
    seen.add(name);
    if (p.env != null && (typeof p.env !== "object" || Array.isArray(p.env))) throw new Error(`procs[${i}].env must be an object`);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(p.env ?? {})) {
      if (!ENV_RE.test(k)) throw new Error(`procs[${i}].env "${k}" is not a variable name`);
      env[k] = String(v);
    }
    return {
      name,
      cmd: String(p.cmd),
      cwd: p.cwd ? String(p.cwd) : "",
      autostart: p.autostart !== false,
      key: p.key ? String(p.key) : null,
      env: p.env ? env : null,
    };
  });
}

/** mprocs' names for the systems, which `$select: os` picks between. */
const OS_NAMES: Record<string, string> = { win32: "windows", darwin: "macos", linux: "linux", freebsd: "freebsd" };

/**
 * Parses mprocs.yaml. Each entry under `procs` is a shell command string, or an object with
 * `shell` or `cmd`, and `cwd`, `env`, `add_path` and `autostart`. Any value can be
 * `{ $select: os, windows: ..., $else: ... }`. mprocs' other fields (autorestart, stop,
 * log) are skipped.
 */
export function parseMprocs(text: string, platform: string = process.platform): Proc[] {
  const json = parseYaml(text);
  const procs = json?.procs;
  if (!procs || typeof procs !== "object" || Array.isArray(procs)) throw new Error("expected procs: with one entry per process");
  const os = OS_NAMES[platform] ?? platform;
  // Picks this system's value out of a `$select: os` block, all the way down.
  const pick = (v: any, where: string): any => {
    if (Array.isArray(v)) return v.map((x, i) => pick(x, `${where}[${i}]`));
    if (!v || typeof v !== "object") return v;
    if ("$select" in v) {
      if (v.$select !== "os") throw new Error(`${where}: only $select: os is supported`);
      if (os in v) return pick(v[os], where);
      if ("$else" in v) return pick(v.$else, where);
      throw new Error(`${where}: no value for ${os} and no $else`);
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pick(x, `${where}.${k}`)]));
  };
  return Object.entries(procs).map(([name, raw]): Proc => {
    const where = `procs.${name}`;
    if (!NAME_RE.test(name)) throw new Error(`${where}: a name can't hold a slash`);
    const p = pick(typeof raw === "string" ? { shell: raw } : raw, where);
    let cmd: string | string[];
    if (typeof p?.shell === "string") cmd = p.shell;
    else if (Array.isArray(p?.cmd) && p.cmd.length) cmd = p.cmd.map(String);
    else throw new Error(`${where} needs shell or cmd`);
    // `<CONFIG_DIR>` means the folder the file is in, which a relative cwd starts from anyway.
    const cwd = p.cwd ? String(p.cwd).replace(/^<CONFIG_DIR>[\\/]?/, "") : "";
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(p.env ?? {})) {
      if (!ENV_RE.test(k)) throw new Error(`${where}.env "${k}" is not a variable name`);
      // null clears a variable in mprocs. VS Code can only add variables, so it is left as it is.
      if (v != null) env[k] = String(v);
    }
    // add_path puts folders in front of PATH.
    if (p.add_path) {
      const sep = platform === "win32" ? ";" : ":";
      const dirs = [p.add_path].flat().map(String);
      env[platform === "win32" ? "Path" : "PATH"] = [...dirs, process.env.PATH ?? process.env.Path ?? ""].join(sep);
    }
    return { name, cmd, cwd, autostart: p.autostart !== false, key: null, env: Object.keys(env).length ? env : null };
  });
}

/**
 * One id per repo folder, so two workspace folders inside the same repo share one set
 * of processes. Windows paths compare without case or slash style.
 */
export function repoKey(root: string): string {
  let r = root.replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^[A-Za-z]:/.test(r)) r = r.toLowerCase();
  return r;
}

// Home row first, then everything else. One letter each until they run out, then pairs.
const HOME = "asdfghjkl";
const REST = "qwertyuiopzxcvbnm";

/**
 * Hands out letters, one entry per item, skipping `reserved` letters. `preferred[i]` is what
 * the person chose and wins when it is free. The rest fill in from the alphabet and never start
 * with a chosen letter, so typing a chosen letter always lands where the person expects.
 */
export function assignLetters(count: number, reserved = "", preferred: (string | null | undefined)[] = []): string[] {
  const out: (string | null)[] = new Array(count).fill(null);
  const taken = new Set<string>();
  for (let i = 0; i < count; i++) {
    const p = String(preferred[i] ?? "").toLowerCase();
    if (/^[a-z]+$/.test(p) && ![...p].some((c) => reserved.includes(c)) && !taken.has(p)) {
      out[i] = p;
      taken.add(p);
    }
  }
  // If someone chose "ab", nobody else gets a plain "a", or typing it would stop there.
  const starts = new Set([...taken].map((h) => h[0]));
  const letters = [...(HOME + REST)].filter((c) => !reserved.includes(c) && !starts.has(c));
  const need = out.filter((h) => !h).length;
  const pool: string[] = [];
  if (need <= letters.length) pool.push(...letters);
  else for (const a of letters) for (const b of letters) pool.push(a + b);
  let next = 0;
  return out.map((h) => h ?? pool[next++] ?? "");
}
