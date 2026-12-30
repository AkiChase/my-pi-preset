import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildConfigPlan, buildExtensionPlan, buildPackagePlan, buildPnpmExcludeEnv, buildSelfFilterPlan, composeManifest, desiredSelfEntry, isSensitivePath, leafEntries, normalizeKeybinding, resolvePnpmUpdateCommand } from "./sync.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts/sync.mjs");
const SELF = "npm:@akichase/my-pi-preset";
const FAKE_PI = `#!/bin/sh
printf '%s\\n' "$*" >> "$PI_CALLS_FILE"
[ -n "$PI_CWD_FILE" ] && pwd -P >> "$PI_CWD_FILE"
[ "$1" = list ] && printf '%s\\n' "$PI_LIST_OUTPUT"
exit 0
`;

function cli(t, { manifest = { packages: {} }, profile, profileFiles = {}, args = [], list = "User packages:", files = {}, prepareAgent, cwd, env = {} } = {}) {
 const box = mkdtempSync(join(tmpdir(), "sync-smoke-")); t.after(() => rmSync(box, { recursive: true, force: true }));
 const bin = join(box, "bin"), agent = join(box, "agent"), manifestPath = join(box, "preset.json"), calls = join(box, "calls");
 mkdirSync(bin); mkdirSync(agent); writeFileSync(join(bin, "pi"), FAKE_PI, { mode: 0o755 }); chmodSync(join(bin, "pi"), 0o755);
 writeFileSync(manifestPath, JSON.stringify(manifest)); writeFileSync(calls, "");
 for (const [name, value] of Object.entries(files)) {
  const target = join(agent, name); mkdirSync(dirname(target), { recursive: true }); writeFileSync(target, value);
 }
 prepareAgent?.(agent);
 const profileArgs = [];
 if (profile !== undefined) {
  const profileDir = join(box, "profile"); mkdirSync(profileDir);
  writeFileSync(join(profileDir, "profile.json"), JSON.stringify(profile));
  for (const [name, value] of Object.entries(profileFiles)) writeFileSync(join(profileDir, name), value);
  profileArgs.push("--profile", join(profileDir, "profile.json"));
 }
 const result = spawnSync(process.execPath, [script, "--manifest", manifestPath, ...profileArgs, ...args], { cwd, encoding: "utf8", env: { ...process.env, PI_BIN: join(bin, "pi"), PI_CODING_AGENT_DIR: agent, PI_CALLS_FILE: calls, PI_LIST_OUTPUT: list, ...env } });
 return { ...result, calls: readFileSync(calls, "utf8").trim().split("\n").filter(Boolean), agent };
}

test("package planning removes undeclared packages, keeps pins and switches local sources", () => {
 const installed = [
  { source: "npm:one", installedPath: "/one" }, { source: "npm:old", installedPath: "/old" },
  { source: "npm:pinned@1.0.0", installedPath: "/pinned" }, { source: SELF, installedPath: "/remote" },
 ];
 const normal = buildPackagePlan(["npm:one", "npm:two@1.2.3", "npm:pinned@1.0.0"], installed, undefined);
 assert.deepEqual(normal.map(step => [step.action, step.target]), [["update", "npm:one"], ["install", "npm:two@1.2.3"], ["keep", "npm:pinned@1.0.0"], ["remove", "npm:old"], ["remove", SELF]]);
 const local = buildPackagePlan(["/checkout"], installed, { root: "/checkout", dev: true });
 assert.deepEqual(local[0], { domain: "packages", action: "remove", target: SELF, beforeInstall: true, reason: "switch this repo between remote and dev sources" });
 assert.ok(local.some(step => step.action === "install" && step.target === "/checkout"));
});

test("configuration planning covers nested leaves, null, undeclared removal, preserve and flat bindings", () => {
 const declared = leafEntries({ retry: { maxRetries: 5 }, markdown: { mermaid: null } }, { emptyObjectsAreLeaves: false });
 const steps = buildConfigPlan({ domain: "settings", declared, current: { retry: { maxRetries: 3, delay: 1 }, markdown: { mermaid: "on" }, theme: "dark" }, preserve: [["theme"]] });
 assert.deepEqual(steps.filter(step => step.action !== "keep").map(step => [step.action, step.target]), [["set", "retry.maxRetries"], ["unset", "markdown.mermaid"], ["unset", "retry.delay"], ["preserve", "theme"]]);
 const bindings = buildConfigPlan({ domain: "keybindings", declared: [{ path: ["app.rename"], value: [] }], current: { "app.rename": "ctrl+r", old: "x" }, preserve: [["old"]], flat: true, equals: (a, b) => JSON.stringify(normalizeKeybinding(a)) === JSON.stringify(normalizeKeybinding(b)) });
 assert.deepEqual(bindings.map(step => [step.action, step.target]), [["set", "app.rename"], ["preserve", "old"]]);
});

test("direct extension planning preserves explicit roots and prunes the rest", () => {
 const entries = [
  { path: "/agent/extensions/one.ts", target: "one.ts", directory: false },
  { path: "/agent/extensions/two", target: "two", directory: true },
 ];
 const plan = buildExtensionPlan(entries, ["two"]);
 assert.deepEqual(plan.map(step => [step.action, step.target]), [["remove", "one.ts"], ["preserve", "two"]]);
});

test("CLI extension sync prunes only direct Pi roots", t => {
 const manifest = { packages: {}, preserve: { extensions: ["saved.ts"] } };
 const files = {
  "extensions/remove.ts": "export default () => {}\n",
  "extensions/remove.ts.metadata": "keep",
  "extensions/saved.ts": "export default () => {}\n",
  "extensions/config.json": "{\"keep\":true}",
  "extensions/.hidden.ts": "export default () => {}\n",
  "extensions/directory/index.ts": "export default () => {}\n",
  "extensions/manifest/package.json": JSON.stringify({ pi: { extensions: ["src/entry.ts"] } }),
  "extensions/manifest/src/entry.ts": "export default () => {}\n",
  "extensions/support/nested.ts": "export default () => {}\n",
 };
 const pruned = cli(t, { manifest, args: ["--sync", "extensions"], files });
 assert.equal(pruned.status, 0, pruned.stderr); assert.deepEqual(pruned.calls, []);
 assert.equal(existsSync(join(pruned.agent, "extensions/remove.ts")), false);
 assert.ok(existsSync(join(pruned.agent, "extensions/.hidden.ts")));
 assert.ok(existsSync(join(pruned.agent, "extensions/remove.ts.metadata")));
 assert.ok(existsSync(join(pruned.agent, "extensions/saved.ts")));
 assert.equal(existsSync(join(pruned.agent, "extensions/directory")), false);
 assert.equal(existsSync(join(pruned.agent, "extensions/manifest")), false);
 assert.ok(existsSync(join(pruned.agent, "extensions/config.json")));
 assert.ok(existsSync(join(pruned.agent, "extensions/support/nested.ts")));
});

test("extension dry-run is non-mutating and the default sync includes the extensions domain", t => {
 const files = { "extensions/remove.js": "export default () => {}\n" };
 const scoped = cli(t, { manifest: { packages: {} }, args: ["--sync", "extensions", "--dry-run"], files });
 assert.equal(scoped.status, 0, scoped.stderr); assert.deepEqual(scoped.calls, []);
 assert.ok(existsSync(join(scoped.agent, "extensions/remove.js")));
 assert.match(scoped.stderr, /remove\s+extensions\s+remove\.js/);

 const all = cli(t, { manifest: { packages: {} }, args: ["--dry-run"], files });
 assert.equal(all.status, 0, all.stderr); assert.deepEqual(all.calls, ["list"]);
 assert.match(all.stderr, /sync\s+packages, settings, keybindings, files, extensions/);
 assert.ok(existsSync(join(all.agent, "extensions/remove.js")));
});

test("an unknown manifest field is rejected before any side effect", t => {
 const unknown = cli(t, { manifest: { packages: {}, setings: {} } });
 assert.equal(unknown.status, 1); assert.deepEqual(unknown.calls, []);
 assert.match(unknown.stderr, /unknown field "setings"/);
});

test("sync removes undeclared packages and settings but keeps pi-owned and preserved state", t => {
 const settings = { packages: ["npm:one"], lastChangelogVersion: "1", extensionChangelogVersions: { a: "1" }, theme: "dark", stray: true };
 const result = cli(t, {
  manifest: { packages: {}, preserve: { settings: ["theme"] } },
  list: "User packages:\n  npm:one\n    /one\nProject packages:\n  npm:project\n    /project",
  files: { "settings.json": JSON.stringify(settings) },
 });
 assert.equal(result.status, 0, result.stderr);
 assert.deepEqual(result.calls, ["list", "remove npm:one", "list"]);
 const { stray, ...kept } = settings;
 assert.equal(stray, true);
 assert.deepEqual(JSON.parse(readFileSync(join(result.agent, "settings.json"), "utf8")), kept);
});

test("extension prune removes directory symlinks without following their targets", t => {
 const box = mkdtempSync(join(tmpdir(), "sync-extension-link-"));
 t.after(() => rmSync(box, { recursive: true, force: true }));
 const agent = join(box, "agent"), extensions = join(agent, "extensions"), bin = join(box, "bin");
 const outside = join(box, "outside"), manifestPath = join(box, "preset.json"), calls = join(box, "calls");
 mkdirSync(extensions, { recursive: true }); mkdirSync(bin); mkdirSync(outside);
 writeFileSync(join(bin, "pi"), FAKE_PI, { mode: 0o755 }); chmodSync(join(bin, "pi"), 0o755);
 writeFileSync(join(outside, "index.ts"), "export default () => {}\n");
 symlinkSync(outside, join(extensions, "linked"));
 writeFileSync(manifestPath, JSON.stringify({ packages: {} })); writeFileSync(calls, "");
 const result = spawnSync(process.execPath, [script, "--manifest", manifestPath, "--sync", "extensions"], {
  encoding: "utf8", env: { ...process.env, PI_BIN: join(bin, "pi"), PI_CODING_AGENT_DIR: agent, PI_CALLS_FILE: calls, PI_LIST_OUTPUT: "User packages:" },
 });
 assert.equal(result.status, 0, result.stderr);
 assert.equal(existsSync(join(extensions, "linked")), false);
 assert.ok(existsSync(join(outside, "index.ts")));
});

test("extension prune refuses a package at the shared extensions root", t => {
 const result = cli(t, {
  manifest: { packages: {} },
  args: ["--sync", "extensions"],
  files: {
   "extensions/package.json": JSON.stringify({ pi: { extensions: ["root.ts"] } }),
   "extensions/root.ts": "export default () => {}\n",
  },
 });
 assert.equal(result.status, 1); assert.deepEqual(result.calls, []);
 assert.ok(existsSync(join(result.agent, "extensions/package.json")));
 assert.match(result.stderr, /cannot prune extensions/);
});

test("extension manifest validation rejects path-like preserved roots", t => {
 const result = cli(t, { manifest: { packages: {}, preserve: { extensions: ["../outside.ts"] } }, args: ["--sync", "extensions"] });
 assert.equal(result.status, 1); assert.deepEqual(result.calls, []);
 assert.match(result.stderr, /preserve\.extensions\[0\]/);
});

test("an unreadable extensions root is ignored", t => {
 const result = cli(t, {
  manifest: { packages: {} }, args: ["--sync", "extensions"],
  prepareAgent: (agent) => {
   const extensions = join(agent, "extensions"); mkdirSync(extensions);
   chmodSync(extensions, 0o000);
  },
 });
 chmodSync(join(result.agent, "extensions"), 0o755);
 assert.equal(result.status, 0, result.stderr);
 assert.deepEqual(result.calls, []);
});

test("unselected extensions do not inspect an extension package at the shared root", t => {
 const result = cli(t, {
  manifest: { packages: {} },
  args: ["--sync", "settings"],
  files: {
   "extensions/package.json": JSON.stringify({ pi: { extensions: ["root.ts"] } }),
   "extensions/root.ts": "export default () => {}\n",
  },
 });
 assert.equal(result.status, 0, result.stderr); assert.deepEqual(result.calls, []);
 assert.ok(existsSync(join(result.agent, "extensions/root.ts")));
});

test("CLI smoke applies package/config plan through the configured pi binary", t => {
 const result = cli(t, { manifest: { packages: { "npm:one": "latest" }, settings: { retry: { maxRetries: 5 } }, preserve: { settings: ["theme"] } }, list: "User packages:\n  npm:one\n    /installed", files: { "settings.json": JSON.stringify({ retry: { maxRetries: 1 }, theme: "dark" }) } });
 assert.equal(result.status, 0, result.stderr); assert.deepEqual(result.calls, ["list", "update npm:one", "list"]);
 assert.match(result.stderr, /reading Pi packages and configuration/);
 assert.deepEqual(JSON.parse(readFileSync(join(result.agent, "settings.json"), "utf8")), { retry: { maxRetries: 5 }, theme: "dark" });
});

test("pi runs from the agent directory, not the caller's pnpm workspace", t => {
 const box = mkdtempSync(join(tmpdir(), "sync-cwd-")); t.after(() => rmSync(box, { recursive: true, force: true }));
 const workspace = join(box, "workspace"), cwdFile = join(box, "cwds");
 mkdirSync(workspace); writeFileSync(join(workspace, "pnpm-workspace.yaml"), "autoInstallPeers: false\n"); writeFileSync(cwdFile, "");
 const result = cli(t, { cwd: workspace, env: { PI_CWD_FILE: cwdFile }, manifest: { packages: { "npm:one": "latest", "npm:two": "latest" } }, list: "User packages:\n  npm:one\n    /installed" });
 assert.equal(result.status, 0, result.stderr);
 assert.deepEqual(result.calls, ["list", "install npm:two", "update npm:one", "list"]);
 const cwds = readFileSync(cwdFile, "utf8").trim().split("\n");
 assert.equal(cwds.length, 4);
 for (const dir of cwds) assert.equal(dir, realpathSync(result.agent));
});

test("preset pi-btw declaration is installed by a future package sync", t => {
 const manifest = JSON.parse(readFileSync(join(root, "pi-preset.json"), "utf8"));
 const result = cli(t, { manifest, args: ["--sync", "packages"], list: "User packages:" });
 assert.equal(result.status, 0, result.stderr);
 assert.ok(result.calls.includes("install npm:@narumitw/pi-btw"));
});

test("preset pi-tui-kit declaration is installed by a future package sync", t => {
 const manifest = JSON.parse(readFileSync(join(root, "pi-preset.json"), "utf8"));
 const result = cli(t, { manifest, args: ["--sync", "packages"], list: "User packages:" });
 assert.equal(result.status, 0, result.stderr);
 assert.ok(result.calls.includes("install npm:@narumitw/pi-tui-kit"));
});

test("CLI dry-run plans without package calls or writes", t => {
 const result = cli(t, { manifest: { packages: { "npm:one": "latest" }, settings: { retry: { maxRetries: 5 } } }, args: ["--dry-run"], list: "User packages:", files: { "settings.json": '{"theme":"dark"}' } });
 assert.equal(result.status, 0, result.stderr); assert.deepEqual(result.calls, ["list"]); assert.equal(readFileSync(join(result.agent, "settings.json"), "utf8"), '{"theme":"dark"}');
});

test("CLI rejects malformed manifest before invoking pi or writing configuration", t => {
 const result = cli(t, { manifest: { packages: { "./local": "latest" } }, files: { "settings.json": '{"safe":true}' } });
 assert.equal(result.status, 1); assert.deepEqual(result.calls, []); assert.equal(readFileSync(join(result.agent, "settings.json"), "utf8"), '{"safe":true}');
});

test("CLI dev source switch remains observable", t => {
 const switched = cli(t, { manifest: { packages: { [SELF]: "latest" } }, args: ["--dev", "--sync", "packages"], list: `User packages:\n  ${SELF}\n    /remote` });
 assert.equal(switched.status, 0, switched.stderr); assert.ok(switched.calls.includes(`remove ${SELF}`));
});

const PRESET_SOURCE = "npm:@akichase/my-pi-preset";

test("profile composition overrides the preset per package, leaf, binding and file", () => {
 const preset = {
  packages: { [PRESET_SOURCE]: "latest", "npm:pi-btw": "latest", "npm:keep": "latest" },
  settings: { retry: { maxRetries: 5 }, npmCommand: ["pnpm"] },
  keybindings: { a: "x", b: "y" },
  files: { "history.json": { shortcut: "alt+r" }, "web.json": { x: 1, nested: { a: 1 } } },
  preserve: { settings: ["theme", "defaultModel"], keybindings: [], files: { "web.json": ["apiKey"] }, extensions: ["orca.ts"] },
 };
 const profile = {
  packages: { "npm:PI-BTW": false, "npm:@AkiChase/my-pi-preset": { disable: ["memory", "trellis"] }, "npm:new": "1.0.0" },
  settings: { retry: { baseDelayMs: 1000 }, npmCommand: null, defaultModel: "m" },
  keybindings: { a: "z" },
  files: { "history.json": false, "web.json": { apiKey: "k", nested: { b: 2 } } },
  preserve: { settings: ["retry.maxRetries"], extensions: ["mine.ts", "orca.ts"] },
 };
 const before = JSON.stringify(preset);
 const composed = composeManifest(preset, profile, "/profile");
 assert.equal(JSON.stringify(preset), before, "the preset object is not mutated");
 assert.deepEqual(composed.manifest, {
  packages: { "npm:keep": "latest", "npm:@AkiChase/my-pi-preset": "latest", "npm:new": "1.0.0" },
  settings: { retry: { baseDelayMs: 1000 }, npmCommand: null, defaultModel: "m" },
  keybindings: { a: "z", b: "y" },
  files: { "web.json": { x: 1, nested: { a: 1, b: 2 }, apiKey: "k" } },
  preserve: { settings: ["theme", "retry.maxRetries"], keybindings: [], files: { "web.json": [] }, extensions: ["orca.ts", "mine.ts"] },
 });
 assert.deepEqual(composed.selfDisable, ["memory", "trellis"]);
 assert.deepEqual(composed.deleteFiles, ["history.json"]);
 assert.deepEqual(composed.sensitiveFiles, []);
 const pinned = composeManifest(preset, { packages: { [PRESET_SOURCE]: { version: "v2" } } }, "/profile");
 assert.equal(pinned.manifest.packages[PRESET_SOURCE], "v2");
 assert.deepEqual(pinned.selfDisable, []);
});

test("profile files can be read from a path and are marked sensitive", t => {
 const box = mkdtempSync(join(tmpdir(), "sync-profile-")); t.after(() => rmSync(box, { recursive: true, force: true }));
 writeFileSync(join(box, "models.json"), JSON.stringify({ providers: { p: { apiKey: "secret" } } }));
 const composed = composeManifest({ packages: {} }, { files: { "models.json": "./models.json" } }, box);
 assert.deepEqual(composed.manifest.files, { "models.json": { providers: { p: { apiKey: "secret" } } } });
 assert.deepEqual(composed.sensitiveFiles, ["models.json"]);
 assert.ok(isSensitivePath(["exaApiKey"])); assert.ok(isSensitivePath(["headers", "Authorization"]));
 assert.ok(isSensitivePath(["accessToken"])); assert.equal(isSensitivePath(["compaction", "reserveTokens"]), false);
});

test("CLI profile removes disabled packages, writes models.json from a path and deletes disabled files", t => {
 const secret = "sk-profile-secret-value";
 const result = cli(t, {
  manifest: { packages: { "npm:pi-btw": "latest", "npm:keep": "latest" }, files: { "history.json": { shortcut: "alt+r" }, "web.json": { exaApiKey: "preset-key" } } },
  profile: { packages: { "npm:pi-btw": false }, files: { "history.json": false, "models.json": "./models.json" } },
  profileFiles: { "models.json": JSON.stringify({ providers: { proxy: { baseUrl: "https://example.invalid", apiKey: secret } } }) },
  list: "User packages:\n  npm:pi-btw\n    /btw\n  npm:keep\n    /keep",
  files: { "history.json": "{\"shortcut\":\"x\"}", "web.json": "{\"exaApiKey\":\"old-local-key\"}" },
 });
 assert.equal(result.status, 0, result.stderr);
 assert.deepEqual(result.calls, ["list", "update npm:keep", "remove npm:pi-btw", "list"]);
 assert.equal(existsSync(join(result.agent, "history.json")), false);
 assert.deepEqual(JSON.parse(readFileSync(join(result.agent, "models.json"), "utf8")), { providers: { proxy: { baseUrl: "https://example.invalid", apiKey: secret } } });
 assert.match(result.stderr, /profile: .*profile\.json/);
 assert.match(result.stderr, /delete\s+files\s+history\.json/);
 for (const value of [secret, "https://example.invalid", "old-local-key", "preset-key"]) assert.equal(result.stderr.includes(value), false, value);
});

test("undeclared models.json is never read, even when it is malformed", t => {
 const result = cli(t, { manifest: { packages: {}, files: { "web.json": { a: 1 } } }, files: { "models.json": "{broken" } });
 assert.equal(result.status, 0, result.stderr);
 assert.equal(readFileSync(join(result.agent, "models.json"), "utf8"), "{broken");
});

test("preserved credential values are not printed", t => {
 const result = cli(t, {
  manifest: { packages: {}, files: { "web.json": { mode: "x" } }, preserve: { files: { "web.json": ["exaApiKey"] } } },
  files: { "web.json": "{\"mode\":\"x\",\"exaApiKey\":\"exa-local-secret\"}" }, args: ["--dry-run"],
 });
 assert.equal(result.status, 0, result.stderr);
 assert.match(result.stderr, /preserve\s+files\s+web\.json:exaApiKey\s+= \*\*\*/);
 assert.equal(result.stderr.includes("exa-local-secret"), false);
});

test("a malformed credential file is reported without quoting its content", t => {
 const result = cli(t, {
  profile: { files: { "models.json": "./models.json" } },
  profileFiles: { "models.json": '{"apiKey": sk-malformed-secret}' },
 });
 assert.equal(result.status, 1);
 assert.match(result.stderr, /is not valid JSON/);
 assert.equal(result.stderr.includes("malformed-secret"), false);
 assert.equal(result.stderr.includes("apiKey"), false);
});

test("credential keys nested in a replaced or removed subtree are masked", () => {
 const plan = buildConfigPlan({
  domain: "settings",
  declared: [{ path: ["auth"], value: null }, { path: ["provider"], value: "plain" }],
  current: { auth: { privateKey: "leak-1", mode: "m" }, provider: { token: "leak-2" } },
  preserve: [], redact: isSensitivePath,
 });
 assert.deepEqual(plan.map(step => step.reason), ['was {"privateKey":"***","mode":"m"} (declared null)', '{"token":"***"} -> "plain"']);
 assert.ok(isSensitivePath(["key"])); assert.ok(isSensitivePath(["privateKey"]));
});

test("a profile preserve entry takes a key back from a preset file the profile also declares", () => {
 const preset = { packages: {}, files: { "w.json": { a: 1, b: 2 } } };
 const composed = composeManifest(preset, { files: { "w.json": { a: 3 } }, preserve: { files: { "w.json": ["b"] } } }, "/profile");
 assert.deepEqual(composed.manifest.files, { "w.json": { a: 3 } });
 assert.deepEqual(composed.manifest.preserve.files, { "w.json": ["b"] });
 assert.deepEqual(preset.files, { "w.json": { a: 1, b: 2 } });
});

test("invalid profiles are rejected before pi runs or files change", t => {
 const cases = [
  [{ packages: { "npm:other": { disable: ["x"] } } }, /only the preset itself/],
  [{ packages: { [PRESET_SOURCE]: { disable: ["extensions/memory.ts"] } } }, /bundled extension name/],
  [{ packages: { [PRESET_SOURCE]: { enable: [] } } }, /unknown field "enable"/],
  [{ packages: { "npm:x": 1 } }, /version string, false/],
  [{ setings: {} }, /unknown field "setings"/],
  [{ files: { "x.json": 3 } }, /an object, a path to a JSON file, or false/],
  [{ files: { "auth.json": false } }, /auth\.json holds credentials/],
  [{ files: { "auth.json": { a: 1 } } }, /auth\.json holds credentials/],
  [{ files: { "x.json": false }, preserve: { files: { "x.json": ["a"] } } }, /is false but also listed/],
  [{ files: { "x.json": "./missing.json" } }, /cannot read profile file for x\.json/],
  [{ preserve: { other: [] } }, /is not a domain/],
 ];
 for (const [profile, pattern] of cases) {
  const result = cli(t, { manifest: { packages: {} }, profile, files: { "settings.json": '{"safe":true}' } });
  assert.equal(result.status, 1, JSON.stringify(profile)); assert.deepEqual(result.calls, []);
  assert.match(result.stderr, pattern);
  assert.equal(readFileSync(join(result.agent, "settings.json"), "utf8"), '{"safe":true}');
 }
});

test("preset filter planning writes object form only when bundled extensions are disabled", () => {
 const other = "npm:other";
 assert.deepEqual(desiredSelfEntry(PRESET_SOURCE, []), PRESET_SOURCE);
 assert.deepEqual(desiredSelfEntry(PRESET_SOURCE, ["memory"]), { source: PRESET_SOURCE, extensions: ["!extensions/memory.ts"] });
 const toObject = buildSelfFilterPlan([other, PRESET_SOURCE], PRESET_SOURCE, ["memory"], "/agent");
 assert.deepEqual(toObject.map(step => [step.action, step.reason]), [["filter", 'all -> ["!extensions/memory.ts"]']]);
 const filtered = { source: "npm:@AkiChase/my-pi-preset", extensions: ["!extensions/memory.ts"] };
 assert.equal(buildSelfFilterPlan([filtered], PRESET_SOURCE, ["memory"], "/agent")[0].action, "keep");
 assert.deepEqual(buildSelfFilterPlan([filtered], PRESET_SOURCE, [], "/agent").map(step => [step.action, step.reason]), [["filter", '["!extensions/memory.ts"] -> all']]);
 assert.deepEqual(buildSelfFilterPlan([other], PRESET_SOURCE, [], "/agent"), []);
 assert.match(buildSelfFilterPlan([other], PRESET_SOURCE, ["memory"], "/agent")[0].reason, /after install/);
});

function presetBox(t) {
 const dir = mkdtempSync(join(tmpdir(), "sync-preset-root-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
 mkdirSync(join(dir, "extensions"));
 for (const name of ["memory", "trellis", "status-bar"]) writeFileSync(join(dir, "extensions", `${name}.ts`), "");
 return dir;
}

test("CLI disables bundled extensions on the preset entry only and restores the string form", t => {
 const installedRoot = presetBox(t);
 const settings = { packages: ["npm:other", { source: "npm:filtered", skills: [] }, PRESET_SOURCE], theme: "dark" };
 const common = {
  manifest: { packages: { [PRESET_SOURCE]: "latest", "npm:other": "latest", "npm:filtered": "latest" }, preserve: { settings: ["theme"] } },
  list: `User packages:\n  ${PRESET_SOURCE}\n    ${installedRoot}\n  npm:other\n    /other\n  npm:filtered (filtered)\n    /filtered`,
  args: ["--sync", "packages"],
 };
 const disabled = cli(t, { ...common, profile: { packages: { [PRESET_SOURCE]: { disable: ["memory", "nope"] } } }, files: { "settings.json": JSON.stringify(settings) } });
 assert.equal(disabled.status, 0, disabled.stderr);
 assert.match(disabled.stderr, /warning: bundled extension "nope" is not in this preset; ignored/);
 const written = JSON.parse(readFileSync(join(disabled.agent, "settings.json"), "utf8"));
 assert.deepEqual(written, { ...settings, packages: ["npm:other", { source: "npm:filtered", skills: [] }, { source: PRESET_SOURCE, extensions: ["!extensions/memory.ts", "!extensions/nope.ts"] }] });

 const restored = cli(t, { ...common, files: { "settings.json": JSON.stringify(written) } });
 assert.equal(restored.status, 0, restored.stderr);
 assert.deepEqual(JSON.parse(readFileSync(join(restored.agent, "settings.json"), "utf8")), settings);

 const dry = cli(t, { ...common, args: ["--sync", "packages", "--dry-run"], profile: { packages: { [PRESET_SOURCE]: { disable: ["memory"] } } }, files: { "settings.json": JSON.stringify(settings) } });
 assert.match(dry.stderr, /filter\s+packages\s+npm:@akichase\/my-pi-preset \(bundled extensions\)/);
 assert.deepEqual(JSON.parse(readFileSync(join(dry.agent, "settings.json"), "utf8")), settings);
});

test("CLI preset filter follows a --dev local entry stored relative to the agent directory", t => {
 const result = cli(t, {
  manifest: { packages: { [PRESET_SOURCE]: "latest" } },
  profile: { packages: { [PRESET_SOURCE]: { disable: ["memory"] } } },
  args: ["--dev", "--sync", "packages"],
  list: `User packages:\n  ${root}\n    ${root}`,
  prepareAgent: agent => writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages: [relative(agent, root)] })),
 });
 assert.equal(result.status, 0, result.stderr);
 assert.doesNotMatch(result.stderr, /warning/);
 const packages = JSON.parse(readFileSync(join(result.agent, "settings.json"), "utf8")).packages;
 assert.deepEqual(packages, [{ source: relative(result.agent, root), extensions: ["!extensions/memory.ts"] }]);
});

test("an installed local package is identified by its install path, not the caller's cwd", t => {
 const cwd = mkdtempSync(join(tmpdir(), "sync-deep-cwd-")); t.after(() => rmSync(cwd, { recursive: true, force: true }));
 const nested = join(cwd, "a", "b"); mkdirSync(nested, { recursive: true });
 // pi prints the source relative to the agent directory; resolved from this cwd it names another path.
 const printed = relative(join(tmpdir(), "elsewhere"), root);
 assert.notEqual(resolve(nested, printed), root);
 const result = cli(t, {
  cwd: nested,
  manifest: { packages: { [PRESET_SOURCE]: "latest" } },
  args: ["--dev", "--sync", "packages", "--dry-run"],
  list: `User packages:\n  ${printed}\n    ${root}`,
 });
 assert.equal(result.status, 0, result.stderr);
 assert.match(result.stderr, /keep\s+packages\s+\S+\s+local checkout; loaded in place/);
 assert.doesNotMatch(result.stderr, /remove\s+packages/);
});

test("a completed sync ends with a sorted, line-comparable summary", t => {
 const presetRoot = presetBox(t);
 const npmRoot = mkdtempSync(join(tmpdir(), "sync-npm-root-")); t.after(() => rmSync(npmRoot, { recursive: true, force: true }));
 writeFileSync(join(npmRoot, "package.json"), JSON.stringify({ version: "1.2.3" }));
 const result = cli(t, {
  manifest: { packages: { [PRESET_SOURCE]: "latest", "npm:zeta": "latest" }, files: { "b.json": { a: 1 }, "a.json": { a: 1 } } },
  profile: { packages: { [PRESET_SOURCE]: { disable: ["memory"] } }, files: { "gone.json": false } },
  list: `User packages:\n  npm:zeta\n    ${npmRoot}\n  ${PRESET_SOURCE}\n    ${presetRoot}`,
  files: { "gone.json": "{}", "settings.json": JSON.stringify({ packages: [PRESET_SOURCE, "npm:zeta"] }) },
 });
 assert.equal(result.status, 0, result.stderr);
 const summary = result.stderr.slice(result.stderr.indexOf("\nSummary\n") + 9).trimEnd().split("\n").map(line => line.replace(/\s+/g, " ").trim());
 assert.deepEqual(summary, [
  "package npm:zeta 1.2.3",
  `preset ${PRESET_SOURCE} unknown`,
  "builtin disabled memory",
  "builtin enabled status-bar",
  "builtin enabled trellis",
  "file written a.json",
  "file written b.json",
  "file deleted gone.json",
 ]);
 const again = cli(t, { manifest: { packages: {} }, files: { "settings.json": "{}" } });
 assert.equal(again.status, 0, again.stderr);
 assert.match(again.stderr, /Already up to date/);
 assert.doesNotMatch(again.stderr, /Summary/);
});

test("credential keys inside arrays of objects are masked", () => {
 const steps = buildConfigPlan({ domain: "files", declared: [{ path: ["providers"], value: null }], current: { providers: [{ name: "a", apiKey: "array-secret" }] }, preserve: [], redact: isSensitivePath });
 assert.equal(steps.length, 1);
 assert.equal(steps[0].reason.includes("array-secret"), false);
 assert.match(steps[0].reason, /"name":"a"/);
});

test("resolvePnpmUpdateCommand switches unpinned npm updates to pnpm add when pnpm is configured", t => {
 const agent = mkdtempSync(join(tmpdir(), "sync-pnpm-unit-")); t.after(() => rmSync(agent, { recursive: true, force: true }));
 const npmDir = join(agent, "npm");
 mkdirSync(npmDir, { recursive: true });
 writeFileSync(join(npmDir, "package.json"), JSON.stringify({ name: "pi-extensions", private: true }));
 const realNpmDir = realpathSync(npmDir);

 assert.deepEqual(
  resolvePnpmUpdateCommand("npm:@akichase/my-pi-preset", { npmCommand: ["pnpm"] }, agent, {}),
  {
   command: "pnpm",
   args: [
    "add",
    "@akichase/my-pi-preset@latest",
    "--dir",
    realNpmDir,
    "--config.auto-install-peers=false",
    "--config.strict-peer-dependencies=false",
    "--config.strict-dep-builds=false",
    "--config.minimum-release-age-exclude=@akichase/my-pi-preset",
   ],
   cwd: realNpmDir,
  },
 );
 assert.deepEqual(
  resolvePnpmUpdateCommand("npm:foo@^1.0.0", { npmCommand: ["/usr/local/bin/pnpm", "--reporter=append-only"] }, agent, {}),
  {
   command: "/usr/local/bin/pnpm",
   args: [
    "--reporter=append-only",
    "add",
    "foo@^1.0.0",
    "--dir",
    realNpmDir,
    "--config.auto-install-peers=false",
    "--config.strict-peer-dependencies=false",
    "--config.strict-dep-builds=false",
    "--config.minimum-release-age-exclude=@akichase/my-pi-preset",
   ],
   cwd: realNpmDir,
  },
 );
 assert.equal(resolvePnpmUpdateCommand("npm:foo", { npmCommand: ["npm"] }, agent, {}), undefined);
 assert.equal(resolvePnpmUpdateCommand("npm:foo", {}, agent, {}), undefined);
 assert.equal(resolvePnpmUpdateCommand("git:github.com/org/repo", { npmCommand: ["pnpm"] }, agent, {}), undefined);
 assert.equal(resolvePnpmUpdateCommand("npm:foo", { npmCommand: ["pnpm"] }, agent, { PI_OFFLINE: "1" }), undefined);
 rmSync(join(npmDir, "package.json"));
 assert.equal(resolvePnpmUpdateCommand("npm:foo", { npmCommand: ["pnpm"] }, agent, {}), undefined);
});

test("CLI package update runs pnpm add instead of pi update when npmCommand is pnpm", t => {
 const bin = mkdtempSync(join(tmpdir(), "sync-pnpm-bin-")); t.after(() => rmSync(bin, { recursive: true, force: true }));
 const pnpmCalls = join(bin, "pnpm-calls");
 const pnpmCwd = join(bin, "pnpm-cwd");
 const fakePnpm = join(bin, "pnpm");
 writeFileSync(pnpmCalls, "");
 writeFileSync(pnpmCwd, "");
 writeFileSync(fakePnpm, `#!/bin/sh
printf '%s\\n' "$*" >> "$PNPM_CALLS_FILE"
pwd -P >> "$PNPM_CWD_FILE"
exit "\${FAKE_PNPM_EXIT:-0}"
`, { mode: 0o755 });
 chmodSync(fakePnpm, 0o755);

 const result = cli(t, {
  manifest: { packages: { "npm:one": "latest" } },
  list: "User packages:\n  npm:one\n    /one",
  args: ["--sync", "packages"],
  files: {
   "settings.json": JSON.stringify({ npmCommand: [fakePnpm], packages: ["npm:one"] }),
   "npm/package.json": JSON.stringify({ name: "pi-extensions", private: true }),
  },
  env: { PNPM_CALLS_FILE: pnpmCalls, PNPM_CWD_FILE: pnpmCwd },
 });
 assert.equal(result.status, 0, result.stderr);
 assert.deepEqual(result.calls, ["list", "list"]);
 const realNpmDir = realpathSync(join(result.agent, "npm"));
 assert.deepEqual(
  readFileSync(pnpmCalls, "utf8").trim().split("\n"),
  [`add one@latest --dir ${realNpmDir} --config.auto-install-peers=false --config.strict-peer-dependencies=false --config.strict-dep-builds=false --config.minimum-release-age-exclude=@akichase/my-pi-preset`],
 );
 assert.deepEqual(readFileSync(pnpmCwd, "utf8").trim().split("\n"), [realNpmDir]);

 const failed = cli(t, {
  manifest: { packages: { "npm:one": "latest" } },
  list: "User packages:\n  npm:one\n    /one",
  args: ["--sync", "packages"],
  files: {
   "settings.json": JSON.stringify({ npmCommand: [fakePnpm], packages: ["npm:one"] }),
   "npm/package.json": JSON.stringify({ name: "pi-extensions", private: true }),
  },
  env: { PNPM_CALLS_FILE: pnpmCalls, PNPM_CWD_FILE: pnpmCwd, FAKE_PNPM_EXIT: "1" },
 });
 assert.equal(failed.status, 1);
 assert.match(failed.stderr, /failed: pnpm add one@latest/);
});

test("buildPnpmExcludeEnv injects self package into npm_config_minimum_release_age_exclude without duplicating", () => {
 assert.deepEqual(buildPnpmExcludeEnv({}), {
  npm_config_minimum_release_age_exclude: "@akichase/my-pi-preset",
 });
 assert.deepEqual(
  buildPnpmExcludeEnv({ npm_config_minimum_release_age_exclude: "other-pkg" }),
  { npm_config_minimum_release_age_exclude: "other-pkg,@akichase/my-pi-preset" },
 );
 const alreadyPresent = { npm_config_minimum_release_age_exclude: "other-pkg,@akichase/my-pi-preset" };
 assert.equal(buildPnpmExcludeEnv(alreadyPresent), alreadyPresent);
});

test("CLI pi install/remove forwards npm_config_minimum_release_age_exclude for self preset", t => {
 const envDump = join(mkdtempSync(join(tmpdir(), "sync-pi-env-")), "env");
 t.after(() => rmSync(dirname(envDump), { recursive: true, force: true }));
 writeFileSync(envDump, "");
 const box = mkdtempSync(join(tmpdir(), "sync-pi-bin-"));
 t.after(() => rmSync(box, { recursive: true, force: true }));
 const fakePi = join(box, "pi");
 writeFileSync(fakePi, `#!/bin/sh
if [ "$1" = list ]; then
  printf '%s\\n' "$PI_LIST_OUTPUT"
else
  printf '%s=%s\\n' "$1" "$npm_config_minimum_release_age_exclude" >> "$PI_ENV_DUMP"
fi
exit 0
`, { mode: 0o755 });
 chmodSync(fakePi, 0o755);

 const result = cli(t, {
  manifest: { packages: { "npm:fresh-pkg": "latest" } },
  list: "User packages:\n  npm:old-pkg\n    /old",
  args: ["--sync", "packages"],
  env: { PI_BIN: fakePi, PI_ENV_DUMP: envDump, npm_config_minimum_release_age_exclude: "" },
 });
 assert.equal(result.status, 0, result.stderr);
 assert.deepEqual(
  readFileSync(envDump, "utf8").trim().split("\n"),
  [
   "install=@akichase/my-pi-preset",
   "remove=@akichase/my-pi-preset",
  ],
 );
});
