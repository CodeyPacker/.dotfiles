// Run with `npm test`, which compiles first. Covers the parts that need no VS Code.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { expandHome, folderKey, parseProjectManager, buildList, searchInclude, excludePatterns, sharedParent, isDirectlyIn, pickLandingFile, assignLetters } = require("../out/repos");

const home = path.resolve("/home/me");

test("expandHome handles ~ and Project Manager's $home", () => {
  assert.strictEqual(expandHome("~/repos", home), path.join(home, "repos"));
  assert.strictEqual(expandHome("$home\\repos", home), path.join(home, "repos"));
  assert.strictEqual(expandHome("~", home), home);
  assert.strictEqual(expandHome("/abs/path", home), "/abs/path");
});

test("folderKey ignores case and slashes when asked", () => {
  assert.strictEqual(folderKey("/A/b/", true), folderKey("/a/B", true));
  assert.notStrictEqual(folderKey("/A/b", false), folderKey("/a/b", false));
});

test("parseProjectManager skips disabled projects and fills missing names", () => {
  const text = JSON.stringify([
    { name: "logos", rootPath: "$home/repos/logos", enabled: true },
    { name: "off", rootPath: "/x/off", enabled: false },
    { rootPath: "/x/noname" },
    { name: "broken" },
  ]);
  assert.deepStrictEqual(parseProjectManager(text, home), [
    { name: "logos", path: path.join(home, "repos/logos") },
    { name: "noname", path: "/x/noname" },
  ]);
  assert.throws(() => parseProjectManager("{}"), /expected a list/);
});

test("buildList puts the window's repos first and lists each folder once", () => {
  const list = buildList(
    [{ name: "zeta", path: "/r/zeta" }],
    [
      { name: "Beta", path: "/r/beta" },
      { name: "zeta-again", path: "/R/ZETA" },
      { name: "alpha", path: "/r/alpha" },
      { name: "beta-dup", path: "/r/beta/" },
    ],
    true,
  );
  assert.deepStrictEqual(
    list.map((e) => [e.repo.name, e.inWindow]),
    [["zeta", true], ["alpha", false], ["Beta", false]],
  );
});

test("sharedParent finds the folder holding the most repos", () => {
  const paths = ["/r/a", "/r/b", "/R/c/", "/work/d", "/work/e/f"];
  assert.strictEqual(sharedParent(paths, true), folderKey("/r", true));
  assert.strictEqual(isDirectlyIn("/r/a", sharedParent(paths, true), true), true);
  assert.strictEqual(isDirectlyIn("/work/d", sharedParent(paths, true), true), false);
});

test("sharedParent is undefined when no two repos share a folder", () => {
  assert.strictEqual(sharedParent(["/r/a", "/work/b"], true), undefined);
  assert.strictEqual(isDirectlyIn("/r/a", undefined, true), false);
});

test("pickLandingFile prefers a README, then the first visible file", () => {
  assert.strictEqual(pickLandingFile([".gitignore", "package.json", "README.md"]), "README.md");
  assert.strictEqual(pickLandingFile(["readme"]), "readme");
  assert.strictEqual(pickLandingFile([".env", "src.ts", "Cargo.toml"]), "Cargo.toml");
  assert.strictEqual(pickLandingFile([".env"]), undefined);
});

test("assignLetters gives chosen letters first and skips reserved ones", () => {
  assert.deepStrictEqual(assignLetters(3, "qjk", [null, "L", null]), ["a", "l", "s"]);
  assert.strictEqual(assignLetters(30, "qjk").every((h) => h.length === 2), true);
});

test("searchInclude limits only when the window has more than one folder", () => {
  assert.strictEqual(searchInclude("logos", 3), "./logos/");
  assert.strictEqual(searchInclude("logos", 1), "");
});

test("excludePatterns keeps only patterns set to true", () => {
  assert.deepStrictEqual(
    excludePatterns({ "**/node_modules": true, "**/off": false, "**/*.js": { when: "$(basename).ts" } }),
    ["**/node_modules"],
  );
  assert.deepStrictEqual(excludePatterns(undefined), []);
});
