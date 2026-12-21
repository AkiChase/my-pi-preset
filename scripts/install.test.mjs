import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createState, handleKey, syncArgs, renderFrame, runSync, cleanText, runInstaller, localCheckout, colorEnv } from "./install.mjs";

const key = (state, name, text = "") => handleKey(state, text, { name });

test("default selections, keyboard toggles and direct review", () => {
  const state = createState();
  assert.equal(state.selected.size, 5);
  key(state, "return"); assert.equal(state.page, "sync");
  key(state, "space"); assert.equal(state.selected.has("packages"), false);
  assert.deepEqual(syncArgs(state, "/preset.json"), ["--manifest", "/preset.json", "--sync", "settings,keybindings,files,extensions"]);
  assert.equal(key(state, "return"), "preview"); assert.equal(state.page, "loading");
  state.page = "review"; key(state, "escape"); assert.equal(state.page, "sync");
  key(state, "a"); key(state, "a");
  assert.equal(state.selected.size, 0);
  key(state, "return"); assert.equal(state.page, "sync"); assert.match(state.notice, /at least one/);
  key(state, "escape"); assert.equal(state.page, "source");
});

test("source and review execution gates; failure cannot apply", () => {
  const state = createState();
  key(state, "down"); key(state, "return"); assert.equal(state.page, "source"); assert.equal(state.dev, false);
  state.page = "error"; assert.equal(key(state, "return"), undefined); assert.equal(state.page, "error");
  state.page = "loading"; assert.equal(key(state, "return"), undefined);
  state.page = "review"; assert.equal(key(state, "return"), "apply");
  assert.equal(handleKey(state, "", { ctrl: true, name: "c" }), "quit");
  const local = createState("/checkout"); key(local, "down"); key(local, "return");
  assert.ok(syncArgs(local, "/preset").includes("--dev"));
});

test("pointer column, no borders, sanitized output and narrow layouts", () => {
  const state = createState(); state.page = "sync";
  const text = renderFrame(state, { columns: 80, rows: 30 });
  const lines = text.split("\n").filter(line => /Packages|Settings/.test(line));
  assert.equal(lines[0].indexOf("Packages"), lines[1].indexOf("Settings"));
  assert.doesNotMatch(text, /[│╭╮╯╰]/);
  assert.equal(cleanText("\x1b[31mred\x1b[0m\x07"), "red");
  state.page = "review";
  assert.match(renderFrame(state, { columns: 35, rows: 20 }), /Enter Apply/);
  assert.match(renderFrame(state, { columns: 20, rows: 10 }), /Terminal too small/);
  for (const page of ["source", "sync", "loading", "review", "error"]) {
    state.page = page; state.plan = ["x".repeat(1000)];
    const narrow = renderFrame(state, { columns: 35, rows: 20, unicode: false });
    assert.ok(narrow.split("\n").every(line => line.length <= 35));
    assert.ok(narrow.split("\n").length <= 19);
  }
});

test("no TTY is refused before children are started", async () => {
  await assert.rejects(runInstaller({ input: { isTTY: false }, output: { isTTY: false } }), /needs a terminal/);
  assert.equal(localCheckout("/nonexistent/install.mjs"), undefined);
});

test("forwarded children regain terminal colors without overriding user choices", () => {
  const tty = { isTTY: true };
  const base = { TERM: "xterm-256color", PATH: "/x" };
  // `true` rather than a number so the child still detects 256/truecolor levels.
  assert.deepEqual(colorEnv(base, tty), { ...base, FORCE_COLOR: "true" });
  for (const extra of [{ NO_COLOR: "1" }, { TERM: "dumb" }, { FORCE_COLOR: "0" }, { FORCE_COLOR: "3" }]) {
    assert.deepEqual(colorEnv({ ...base, ...extra }, tty), { ...base, ...extra });
  }
  // Nothing to forward to, so nothing to restore.
  assert.deepEqual(colorEnv(base, { isTTY: false }), base);
  assert.deepEqual(base, { TERM: "xterm-256color", PATH: "/x" });
});

function shellBox(t) {
  const box = mkdtempSync(join(tmpdir(), "install-shell-"));
  t.after(() => rmSync(box, { recursive: true, force: true }));
  const bin = join(box, "bin"), agent = join(box, "agent");
  mkdirSync(bin); mkdirSync(agent);
  writeFileSync(join(bin, "pi"), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$CALLS"\n[ "$1" = list ] && printf "User packages:\\n"\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(box, "calls"), "");
  writeFileSync(join(box, "preset.json"), JSON.stringify({ packages: {}, settings: { retry: { maxRetries: 5 } } }));
  const env = { ...process.env, PI_BIN: join(bin, "pi"), PI_CODING_AGENT_DIR: agent, CALLS: join(box, "calls") };
  return { box, bin, agent, env };
}

test("shell without arguments needs a controlling terminal", () => {
  const shell = new URL("../install.sh", import.meta.url);
  const noTty = spawnSync("sh", [shell.pathname], { encoding: "utf8", detached: true });
  assert.equal(noTty.status, 1); assert.match(noTty.stderr, /needs a terminal/);
});

test("shell arguments run sync non-interactively and keep its exit code", t => {
  const { box, agent, env } = shellBox(t);
  const shell = new URL("../install.sh", import.meta.url).pathname;
  const dry = spawnSync("sh", [shell, "--manifest", join(box, "preset.json"), "--sync", "settings", "--dry-run"], { encoding: "utf8", detached: true, env });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stderr, /Dry run: nothing was changed/);
  assert.equal(existsSync(join(agent, "settings.json")), false);
  const applied = spawnSync("sh", [shell, "--manifest", join(box, "preset.json"), "--sync", "settings"], { encoding: "utf8", detached: true, env });
  assert.equal(applied.status, 0, applied.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(agent, "settings.json"), "utf8")), { retry: { maxRetries: 5 } });
  const failed = spawnSync("sh", [shell, "--manifest", join(box, "preset.json"), "--bogus"], { encoding: "utf8", detached: true, env });
  assert.equal(failed.status, 1); assert.match(failed.stderr, /Unknown option '--bogus'/);
});

test("piped shell with arguments downloads only sync and the preset, then cleans up", t => {
  const { box, bin, agent, env } = shellBox(t);
  const downloads = join(box, "downloads");
  writeFileSync(join(bin, "curl"), `#!/bin/sh
for arg in "$@"; do case "$arg" in https:*) url="$arg" ;; esac; done
while [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then shift; dest="$1"; fi; shift; done
printf '%s\\n' "$dest" >> "${downloads}"
case "$url" in
 */pi-preset.json) cp "${join(box, "preset.json")}" "$dest" ;;
 */sync.mjs) cp "${fileURLToPath(new URL("./sync.mjs", import.meta.url))}" "$dest" ;;
 *) exit 22 ;;
esac
`, { mode: 0o755 });
  const script = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
  const result = spawnSync("sh", ["-s", "--", "--sync", "settings"], { input: script, encoding: "utf8", detached: true, env: { ...env, PATH: `${bin}:${env.PATH}` } });
  assert.equal(result.status, 0, result.stderr);
  const fetched = readFileSync(downloads, "utf8").trim().split("\n");
  assert.deepEqual(fetched.map(path => path.split("/").pop()), ["pi-preset.json", "sync.mjs"]);
  assert.ok(fetched.every(path => !existsSync(path)));
  assert.deepEqual(JSON.parse(readFileSync(join(agent, "settings.json"), "utf8")), { retry: { maxRetries: 5 } });
});

test("offline PTY drives the real installer and piped shell", { skip: process.platform === "win32", timeout: 60000 }, () => {
  const fixture = new URL("./install-pty.py", import.meta.url);
  const result = spawnSync("python3", [fixture.pathname], { encoding: "utf8", timeout: 55000 });
  assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /PASS:/);
});

test("real child argv, preview failure, cancellation, limits and natural exit", async t => {
  const dir = mkdtempSync(join(tmpdir(), "install-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, "fake.mjs");
  writeFileSync(script, 'console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = process.argv.includes("fail") ? 2 : 0;');
  const result = await runSync(script, ["--sync", "settings"], { preview: true });
  assert.equal(result.code, 0); assert.deepEqual(JSON.parse(result.output), ["--sync", "settings", "--dry-run"]);
  assert.equal((await runSync(script, ["fail"], { preview: true })).code, 2);
  const applied = [];
  writeFileSync(script, 'process.stdout.write("apply output"); process.stderr.write(" apply error");');
  const appliedResult = await runSync(script, [], { onOutput: (chunk, stream) => applied.push([stream, chunk.toString()]) });
  assert.equal(appliedResult.code, 0);
  assert.deepEqual(new Set(applied.map(([stream, text]) => `${stream}:${text}`)), new Set(["stdout:apply output", "stderr: apply error"]));
  writeFileSync(script, 'console.error("before signal"); setTimeout(() => process.kill(process.pid, "SIGTERM"), 10);');
  const signalled = await runSync(script, [], { onOutput() {} });
  assert.equal(signalled.signal, "SIGTERM");
  writeFileSync(script, 'process.stdout.write("x".repeat(10000)); setInterval(() => {}, 1000);');
  const limited = await runSync(script, [], { preview: true, maxBytes: 100 });
  assert.match(limited.error, /display limit/);
  writeFileSync(script, 'setInterval(() => {}, 1000);');
  const cancelled = await runSync(script, [], { preview: true, onStart: job => job.cancel() });
  assert.equal(cancelled.error, "Cancelled");
  const timeout = await runSync(script, [], { preview: true, timeoutMs: 50 });
  assert.match(timeout.error, /timed out/);
});
