// Run with `npm test`, which compiles first. Covers the parts that need no VS Code.
const test = require("node:test");
const assert = require("node:assert");
const { parseProcs, parseMprocs, assignLetters, repoKey } = require("../out/procs");

test("parseProcs fills in defaults", () => {
  const [p] = parseProcs('{ "procs": [ { "name": "web", "cmd": "npm run dev" } ] }');
  assert.deepStrictEqual(p, { name: "web", cmd: "npm run dev", cwd: "", autostart: true, key: null, env: null });
});

test("parseProcs keeps cwd, autostart, key and env", () => {
  const [p] = parseProcs('[ { "name": "api", "cmd": "x", "cwd": "svc", "autostart": false, "key": "w", "env": { "PORT": 5000 } } ]');
  assert.deepStrictEqual(p, { name: "api", cmd: "x", cwd: "svc", autostart: false, key: "w", env: { PORT: "5000" } });
});

test("parseProcs rejects bad entries", () => {
  assert.throws(() => parseProcs('{ "nope": 1 }'), /expected/);
  assert.throws(() => parseProcs('[ { "name": "a" } ]'), /needs name and cmd/);
  assert.throws(() => parseProcs('[ { "name": "a/b", "cmd": "x" } ]'), /slash/);
  assert.throws(() => parseProcs('[ { "name": "a", "cmd": "x" }, { "name": "a", "cmd": "y" } ]'), /used twice/);
  assert.throws(() => parseProcs('[ { "name": "a", "cmd": "x", "env": { "A-B": "1" } } ]'), /not a variable name/);
});

test("assignLetters skips reserved letters and gives chosen ones first", () => {
  assert.deepStrictEqual(assignLetters(3, "qjksxruoa", [null, "w", null]), ["d", "w", "f"]);
});

test("assignLetters never starts a free hint with a chosen letter", () => {
  const hints = assignLetters(3, "", ["dz", null, null]);
  assert.strictEqual(hints[0], "dz");
  assert.ok(hints.slice(1).every((h) => !h.startsWith("d")));
});

test("assignLetters switches to pairs when letters run out", () => {
  const hints = assignLetters(30);
  assert.strictEqual(new Set(hints).size, 30);
  assert.ok(hints.every((h) => h.length === 2));
});

test("repoKey ignores case and slash style on Windows paths", () => {
  assert.strictEqual(repoKey("C:\\Code\\App\\"), repoKey("c:/code/app"));
});

test("parseMprocs reads shell strings, cmd lists and the short form", () => {
  const procs = parseMprocs(`
procs:
  web: "npm run dev"
  my api:
    cmd: ["dotnet", "run"]
    cwd: "<CONFIG_DIR>/services/api"
    env: { PORT: 5000, OLD: null }
    autostart: false
`, "linux");
  assert.deepStrictEqual(procs[0], { name: "web", cmd: "npm run dev", cwd: "", autostart: true, key: null, env: null });
  assert.deepStrictEqual(procs[1], { name: "my api", cmd: ["dotnet", "run"], cwd: "services/api", autostart: false, key: null, env: { PORT: "5000" } });
});

test("parseMprocs picks this system's value from $select: os", () => {
  const text = `
procs:
  echo:
    shell:
      $select: os
      windows: "echo %TEXT%"
      $else: "echo $TEXT"
`;
  assert.strictEqual(parseMprocs(text, "win32")[0].cmd, "echo %TEXT%");
  assert.strictEqual(parseMprocs(text, "darwin")[0].cmd, "echo $TEXT");
});

test("parseMprocs puts add_path in front of PATH", () => {
  const [p] = parseMprocs(`procs:\n  a: { shell: "x", add_path: ["/opt/bin"] }\n`, "linux");
  assert.ok(p.env.PATH.startsWith("/opt/bin:"));
});

test("parseMprocs rejects entries with nothing to run", () => {
  assert.throws(() => parseMprocs(`procs:\n  a: { cwd: "x" }\n`, "linux"), /needs shell or cmd/);
  assert.throws(() => parseMprocs(`keymap_procs: {}\n`, "linux"), /expected procs/);
});
