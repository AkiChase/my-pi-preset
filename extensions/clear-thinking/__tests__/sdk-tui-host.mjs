import assert from "node:assert/strict";
import { InteractiveMode } from "../../task-ui/__tests__/editor-host.mjs";
import { fixture, counters } from "./sdk-host.mjs";
import { COMMITTED_TYPE } from "../session.ts";
import { planCleanup } from "../scrub.ts";

const mode = process.argv[4];
assert.ok(mode === "expected" || mode === "fatal");
let f;
const visible = [], stops = [];
const tui = {
    get runtimeHost() { return f.host; },
    get session() { return f.host.session; },
    clearStatusIndicator() {}, createProjectTrustContext() { return undefined; },
    showStatus(text) { visible.push(text); console.log(JSON.stringify({ status: text })); },
    showWarning(text) { visible.push(text); console.log(JSON.stringify({ warning: text })); },
    showError(text) { visible.push(text); console.log(JSON.stringify({ visibleError: text })); },
    getCrashExtensionHint() { return undefined; }, recordCrash() { return false; },
    stop(reason) { stops.push(reason); console.log(JSON.stringify({ stop: reason })); },
    outputPad: 0, toolOutputExpanded: false,
    chatContainer: { addChild(component) {
        const text = component.render(180).join("\n"); visible.push(text); console.log(JSON.stringify({ visibleComponent: text }));
    } },
    ui: { requestRender() {} },
    handleResumeSession: InteractiveMode.prototype.handleResumeSession,
    handleFatalRuntimeError: InteractiveMode.prototype.handleFatalRuntimeError,
    showExtensionError: InteractiveMode.prototype.showExtensionError,
    showExtensionNotify: InteractiveMode.prototype.showExtensionNotify,
    addCustomEntryToChat: InteractiveMode.prototype.addCustomEntryToChat,
};
if (mode === "fatal") {
    f = await fixture("native-fatal-create", "assistant", { tui, failCreate: true });
    await f.host.session.prompt("/clear-thinking");
    throw new Error("Native fatal-runtime negative control unexpectedly returned");
}
let cases = 0;
for (const options of [{ shutdown: "always" }, { shutdown: "thinking" }, { cancelSwitch: true }, { shutdown: "once", cancelSecondSwitch: true }, { shutdown: "always", notifyFails: true }]) {
    f = await fixture(`native-expected-${cases}`, "assistant", { ...options, tui });
    try {
        const start = visible.length;
        await f.host.session.prompt("/clear-thinking");
        const current = visible.slice(start);
        assert.ok(current.some(text => text.includes("Cleanup committed on disk. If session refresh fails")));
        assert.ok(current.at(-1).includes("Cleanup committed on disk, but post-commit refresh is incomplete"));
        assert.equal(stops.length, 0);
        assert.equal(planCleanup(f.text()).entries.filter(row => row.customType === COMMITTED_TYPE).length, 1);
        if (options.shutdown === "thinking") assert.equal(planCleanup(f.text()).counts.thinkingBlocks, 1);
        else assert.equal(planCleanup(f.text()).counts.thinkingBlocks, 0);
        cases++;
    } finally { await f.host.dispose(); }
}
assert.deepEqual(counters(), { fetchCalls: 0, unexpectedProviderCalls: 0, scriptedProviderCalls: 0 });
console.log(JSON.stringify({ nativeCases: cases, stops: stops.length, ...counters() }));
