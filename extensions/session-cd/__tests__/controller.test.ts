import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { it } from "node:test";
import { performSessionCd } from "../controller.ts";
import { deferred, harness } from "./helpers.ts";

it("atomically rewrites the header, changes cwd, and switches the same session file", async t => {
  const h = harness(t);
  const original = readFileSync(h.file!);
  let switched = "";
  h.setSwitch(async (file, settings) => {
    switched = file;
    await settings.withSession?.(h.fresh);
    return { cancelled: false };
  });
  const result = await performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd });
  assert.deepEqual(result, { kind: "switched", fromCwd: h.oldCwd, toCwd: h.newCwd });
  assert.equal(switched, h.file);
  assert.equal(process.cwd(), h.newCwd);
  const current = readFileSync(h.file!);
  assert.equal(JSON.parse(current.toString("utf8").split("\n")[0]!).cwd, h.newCwd);
  assert.ok(current.subarray(current.indexOf(0x0a) + 1).equals(original.subarray(original.indexOf(0x0a) + 1)));
  assert.deepEqual(readdirSync(dirname(h.file!)).filter(name => name.includes(".session-cd-")), []);
  assert.match(h.notifications.at(-1)!.message, /Working directory changed/);
});

it("already being in the canonical target is a no-op", async t => {
  const h = harness(t);
  let switches = 0;
  h.setSwitch(async () => { switches++; return { cancelled: false }; });
  const result = await performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd + "/../old" });
  assert.deepEqual(result, { kind: "noop", cwd: h.oldCwd });
  assert.equal(switches, 0);
  assert.equal(JSON.parse(readFileSync(h.file!, "utf8").split("\n")[0]!).cwd, h.oldCwd);
});

it("refuses a busy session before querying or mutating", async t => {
  const h = harness(t);
  h.ctx.isIdle = () => false;
  let queries = 0;
  h.bus.get("runtime-tasks:query-active")!.add(() => { queries++; });
  await assert.rejects(performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd }), /idle/);
  assert.equal(queries, 0);
  assert.equal(process.cwd(), h.oldCwd);
});

for (const mode of ["cancelled", "threw"] as const) {
  it(`restores exact session bytes and cwd when switchSession ${mode}`, async t => {
    const h = harness(t);
    const original = readFileSync(h.file!);
    h.setSwitch(async (_file, settings) => {
      await settings.withSession?.(h.fresh);
      if (mode === "threw") throw new Error("replacement failed");
      return { cancelled: true };
    });
    await assert.rejects(performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd }), /cancelled|replacement failed/);
    assert.deepEqual(readFileSync(h.file!), original);
    assert.equal(process.cwd(), h.oldCwd);
    assert.deepEqual(readdirSync(dirname(h.file!)).filter(name => name.includes(".session-cd-")), []);
  });
}

it("a missing fresh context rolls back instead of claiming success", async t => {
  const h = harness(t);
  const original = readFileSync(h.file!);
  h.setSwitch(async () => ({ cancelled: false }));
  await assert.rejects(performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd }), /did not provide/);
  assert.deepEqual(readFileSync(h.file!), original);
  assert.equal(process.cwd(), h.oldCwd);
});

it("withSession dispatches resumePrompt without awaiting the run", async t => {
  const h = harness(t);
  const pending = deferred<void>();
  const calls: Array<{ content: string; options: unknown }> = [];
  h.fresh.sendUserMessage = (content: string, options: unknown) => { calls.push({ content, options }); return pending.promise; };
  h.setSwitch(async (_file, settings) => {
    await settings.withSession?.(h.fresh);
    return { cancelled: false };
  });
  const result = await performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd, resumePrompt: "continue" });
  assert.equal(result.kind, "switched");
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [{ content: "continue", options: { expandPromptTemplates: true } }]);
  pending.resolve();
  await pending.promise;
});

it("resume and notification failures stay isolated from native session replacement", async t => {
  const h = harness(t);
  const pending = deferred<void>();
  h.fresh.sendUserMessage = () => pending.promise;
  h.fresh.ui.notify = () => { throw new Error("ui unavailable"); };
  h.setSwitch(async (_file, settings) => {
    await settings.withSession?.(h.fresh);
    return { cancelled: false };
  });
  await assert.doesNotReject(performSessionCd(h.pi, h.ctx, { targetDir: h.newCwd, resumePrompt: "continue" }));
  await new Promise<void>(resolve => setImmediate(resolve));
  pending.reject(new Error("provider failed"));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(process.cwd(), h.newCwd);
});
