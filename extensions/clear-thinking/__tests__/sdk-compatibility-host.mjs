import assert from "node:assert/strict";
import { fixture, counters } from "./sdk-host.mjs";
import { planCleanup } from "../scrub.ts";

const f = await fixture("accepted-official-idle", "assistant");
let release, entered;
const hold = new Promise(resolve => { release = resolve; });
const ready = new Promise(resolve => { entered = resolve; });
const extension = f.host.session.resourceLoader.getExtensions().extensions[0];
// Fixture-only public input handler: keep the submitted input in preparation, without model calls.
extension.handlers.set("input", [...extension.handlers.get("input") ?? [], async () => {
    entered(); await hold; return { action: "handled" };
}]);
try {
    const input = f.host.session.prompt("An input prepared by an offline fixture handler");
    const inputOutcome = input.then(() => "handled", error => error.message);
    await ready;
    const ctx = f.host.session.extensionRunner.createCommandContext();
    const reportedIdle = ctx.isIdle(), pendingQueues = ctx.hasPendingMessages();
    const clear = f.host.session.prompt("/clear-thinking");
    // Drain the current microtask work, without a fixed sleep or a fake SDK readiness flag.
    await new Promise(resolve => setImmediate(resolve));
    const earlyConfirmation = f.confirmations.length > 0;
    release();
    const outcome = await inputOutcome;
    await clear;
    if (reportedIdle && !pendingQueues) assert.equal(earlyConfirmation, true, "Use the accepted official idle report, not private preflight state");
    else assert.equal(earlyConfirmation, false, "An improved SDK idle report must postpone confirmation");
    assert.equal(f.confirmations.length, 1);
    assert.equal(planCleanup(f.text()).counts.thinkingBlocks, 0);
    assert.equal(planCleanup(f.text()).counts.toolCallSignatures, 0);
    assert.deepEqual(counters(), { fetchCalls: 0, unexpectedProviderCalls: 0, scriptedProviderCalls: 0 });
    console.log(JSON.stringify({ reportedIdle, pendingQueues, earlyConfirmation, inputOutcome: outcome, ...counters() }));
} finally { release(); await f.host.dispose(); }
