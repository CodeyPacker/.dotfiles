// The parts of Jump that need no VS Code, so the tests can run them in plain Node.
import * as os from "os";
import * as path from "path";

export interface Repo {
  name: string;
  path: string;
}

/** Turns "~/repos" or "$home/repos" (Project Manager's spelling) into a full path. */
export function expandHome(p: string, home = os.homedir()): string {
  if (p === "~" || p === "$home") return home;
  for (const prefix of ["~/", "~\\", "$home/", "$home\\"]) {
    if (p.startsWith(prefix)) return path.join(home, p.slice(prefix.length));
  }
  return p;
}

/**
 * One spelling per folder, so the same repo found twice is listed once.
 * Windows ignores case and slash direction, so the key does too.
 */
export function folderKey(p: string, ignoreCase = process.platform === "win32"): string {
  const key = path.resolve(p).replace(/\\/g, "/").replace(/\/+$/, "");
  return ignoreCase ? key.toLowerCase() : key;
}

/** Reads Project Manager's projects.json. Skips disabled projects. Throws on bad JSON. */
export function parseProjectManager(text: string, home = os.homedir()): Repo[] {
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error("projects.json: expected a list");
  const repos: Repo[] = [];
  for (const item of data) {
    if (typeof item?.rootPath !== "string" || item.enabled === false) continue;
    const full = expandHome(item.rootPath, home);
    const name = typeof item.name === "string" && item.name ? item.name : path.basename(full);
    repos.push({ name, path: full });
  }
  return repos;
}

export interface Entry {
  repo: Repo;
  inWindow: boolean;
}

/**
 * The picker's rows: repos already in the window first, in the window's order,
 * then every other known repo by name. Each folder appears once.
 */
export function buildList(inWindow: Repo[], known: Repo[], ignoreCase?: boolean): Entry[] {
  const seen = new Set<string>();
  const entries: Entry[] = [];
  for (const repo of inWindow) {
    const key = folderKey(repo.path, ignoreCase);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ repo, inWindow: true });
  }
  const rest: Entry[] = [];
  for (const repo of known) {
    const key = folderKey(repo.path, ignoreCase);
    if (seen.has(key)) continue;
    seen.add(key);
    rest.push({ repo, inWindow: false });
  }
  rest.sort((a, b) => a.repo.name.localeCompare(b.repo.name, undefined, { sensitivity: "base" }));
  return entries.concat(rest);
}

/**
 * The folder that holds the most repos, such as ~/repos, as a folderKey.
 * The picker leaves this folder out, since showing it on most rows adds nothing.
 * Undefined unless at least two repos share a folder.
 */
export function sharedParent(paths: string[], ignoreCase?: boolean): string | undefined {
  const counts = new Map<string, number>();
  for (const p of paths) {
    const parent = folderKey(path.dirname(path.resolve(p)), ignoreCase);
    counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  let best: string | undefined;
  let bestCount = 1;
  for (const [parent, count] of counts) {
    if (count > bestCount) {
      best = parent;
      bestCount = count;
    }
  }
  return best;
}

/** Whether a repo sits directly inside the given folderKey. */
export function isDirectlyIn(p: string, parentKey: string | undefined, ignoreCase?: boolean): boolean {
  return parentKey !== undefined && folderKey(path.dirname(path.resolve(p)), ignoreCase) === parentKey;
}

/**
 * The file to open in a repo you jump to with no saved tabs, so a file from that
 * repo is in front (Run follows the file in front). A README if there is one,
 * otherwise the first file by name that isn't hidden. Undefined if there are none.
 */
export function pickLandingFile(fileNames: string[]): string | undefined {
  const sorted = [...fileNames].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  return sorted.find((n) => /^readme(\.|$)/i.test(n)) ?? sorted.find((n) => !n.startsWith("."));
}

// Hint letters: home row first, then everything else. One letter each until they run out, then pairs.
// The same order as the Run extension, so both popups feel alike.
const HOME = "asdfghjkl";
const REST = "qwertyuiopzxcvbnm";

/**
 * A hint per row. `preferred` holds letters the person chose (from herdr's hints.json);
 * a row gets its choice when it is free and uses no reserved letter. Copied from Run.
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

/**
 * The Search view's "files to include" text that limits a search to one repo.
 * With one folder in the window the search is already limited, and "./name/"
 * would then mean a subfolder called name, so it returns "".
 */
export function searchInclude(folderName: string, folderCount: number): string {
  return folderCount > 1 ? `./${folderName}/` : "";
}

/**
 * The patterns turned on in a files.exclude or search.exclude setting.
 * Entries with a "when" condition are skipped, since ripgrep can't check them.
 */
export function excludePatterns(setting: Record<string, unknown> | undefined): string[] {
  return Object.entries(setting ?? {})
    .filter(([, on]) => on === true)
    .map(([pattern]) => pattern);
}
