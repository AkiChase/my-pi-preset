import assert from "node:assert/strict";
import { it } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import sessionCd, { requestSessionCd, SESSION_CD_INTERNAL_COMMAND } from "../../session-cd.ts";
import { harness, deferred } from "./helpers.ts";

it("registers /cd and routes it through the same transaction owner", async t => {
  const h = harness(t);
  sessionCd(h.pi);
  assert.ok(h.commands.has("cd"));
  assert.ok(h.commands.has(SESSION_CD_INTERNAL_COMMAND));
  await h.commands.get("cd")!.handler(h.newCwd, h.ctx);
  assert.equal(process.cwd(), h.newCwd);
  assert.match(h.notifications.at(-1)!.message, /Working directory changed/);
});

it("internal event requests execute the internal command and resolve when accepted", async t => {
  const h = harness(t);
  sessionCd(h.pi);
  h.pi.sendUserMessage = ((content: string) => {
    const prefix = `/${SESSION_CD_INTERNAL_COMMAND} `;
    assert.ok(content.startsWith(prefix));
    const request = JSON.parse(content.slice(prefix.length)) as { targetDir: string; resumePrompt?: string };
    void h.commands.get(SESSION_CD_INTERNAL_COMMAND)!.handler(JSON.stringify(request), h.ctx);
  }) as ExtensionAPI["sendUserMessage"];
  await requestSessionCd(h.pi, { targetDir: h.newCwd, resumePrompt: "continue" });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(process.cwd(), h.newCwd);
  assert.deepEqual(h.sent, [{ content: "continue", options: { expandPromptTemplates: true } }]);
});

it("accepted request failures stay in the command notification channel", async t => {
  const h = harness(t);
  sessionCd(h.pi);
  h.pi.sendUserMessage = ((content: string) => {
    const prefix = `/${SESSION_CD_INTERNAL_COMMAND} `;
    void h.commands.get(SESSION_CD_INTERNAL_COMMAND)!.handler(content.slice(prefix.length), h.ctx);
  }) as ExtensionAPI["sendUserMessage"];
  await requestSessionCd(h.pi, { targetDir: `${h.root}/missing` });
  for (let i = 0; i < 10 && !h.notifications.some(n => /does not exist/.test(n.message)); i++) {
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.equal(process.cwd(), h.oldCwd);
  assert.match(h.notifications.at(-1)!.message, /does not exist/);
});

it("rejects invalid bridge input before emitting and times out without an owner", async t => {
  const h = harness(t);
  await assert.rejects(requestSessionCd(h.pi, { targetDir: "" }), /requires targetDir/);
  await assert.rejects(requestSessionCd(h.pi, { targetDir: h.newCwd, resumePrompt: 3 } as never), /must be a string/);
  await assert.rejects(requestSessionCd(h.pi, { targetDir: h.newCwd }, 5), /was not accepted/);
});

it("rejects a concurrent bridge request while the native switch is in flight", async t => {
  const h = harness(t);
  sessionCd(h.pi);
  const entered = deferred<void>(), release = deferred<void>();
  h.setSwitch(async (_file, settings) => {
    entered.resolve();
    await release.promise;
    await settings.withSession?.(h.fresh);
    return { cancelled: false };
  });
  h.pi.sendUserMessage = ((content: string) => {
    const prefix = `/${SESSION_CD_INTERNAL_COMMAND} `;
    void h.commands.get(SESSION_CD_INTERNAL_COMMAND)!.handler(content.slice(prefix.length), h.ctx);
  }) as ExtensionAPI["sendUserMessage"];
  await requestSessionCd(h.pi, { targetDir: h.newCwd });
  await entered.promise;
  await assert.rejects(requestSessionCd(h.pi, { targetDir: h.oldCwd }), /already in progress/);
  release.resolve();
  for (let i = 0; i < 10 && process.cwd() !== h.newCwd; i++) await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(process.cwd(), h.newCwd);
});

it("survives the resume shutdown boundary without emitting through the stale runtime", async t => {
  const h = harness(t);
  sessionCd(h.pi);
  h.setSwitch(async (_file, settings) => {
    await h.emit("session_shutdown", { type: "session_shutdown", reason: "resume" });
    await settings.withSession?.(h.fresh);
    return { cancelled: false };
  });
  h.pi.sendUserMessage = ((content: string) => {
    const prefix = `/${SESSION_CD_INTERNAL_COMMAND} `;
    void h.commands.get(SESSION_CD_INTERNAL_COMMAND)!.handler(content.slice(prefix.length), h.ctx);
  }) as ExtensionAPI["sendUserMessage"];
  await requestSessionCd(h.pi, { targetDir: h.newCwd }, 1_000);
  for (let i = 0; i < 10 && process.cwd() !== h.newCwd; i++) {
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.equal(process.cwd(), h.newCwd);
});
