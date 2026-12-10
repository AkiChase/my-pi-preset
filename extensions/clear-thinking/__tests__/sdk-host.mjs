import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentSessionRuntime, createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, VERSION } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import clearThinking from "../index.ts";
import { CHECKPOINT_TYPE, COMMITTED_TYPE } from "../session.ts";
import { HINT_TYPE } from "../notices.ts";
import { planCleanup } from "../scrub.ts";
import { entry, header, reply, signed } from "./fixtures.ts";

const root = process.argv[2];
assert.ok(root);
let fetchCalls = 0, unexpectedProviderCalls = 0, scriptedProviderCalls = 0, cases = 0;
globalThis.fetch = async () => { fetchCalls++; throw new Error("Network forbidden in isolated host tests"); };
export function counters() { return { fetchCalls, unexpectedProviderCalls, scriptedProviderCalls }; }
export async function fixture(name, anchor = "assistant", options = {}) {
    const directory = join(root, name); mkdirSync(directory, { recursive: true });
    const file = join(directory, "session.jsonl");
    const message = reply(options.noTargets ? undefined : signed());
    message.provider = "clear-fixture";
    const rows = [
        { ...header, cwd: directory },
        entry("model", null, { type: "model_change", provider: "clear-fixture", modelId: "fixture" }),
        entry("level", "model", { type: "thinking_level_change", thinkingLevel: "off" }),
        entry("user", "level", { type: "message", message: { role: "user", content: "Original input", timestamp: 1 } }),
        entry("assistant", "user", { type: "message", message }),
        entry("custom", "assistant", { type: "custom_message", customType: "fixture", content: "Visible custom", display: true }),
        entry("other", "user", { type: "message", message }),
    ];
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    const modelRuntime = await ModelRuntime.create({ authPath: join(directory, "auth.json"), modelsPath: null,
        modelsStorePath: join(directory, "models-store.json"), refreshOnCreate: false, allowModelNetwork: false });
    const requests = [], responses = [...options.responses ?? []];
    modelRuntime.registerProvider("clear-fixture", { api: "openai-responses", baseUrl: "https://offline.invalid", apiKey: "offline",
        models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], contextWindow: 100000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
        streamSimple: (_model, context) => {
            if (!responses.length) { unexpectedProviderCalls++; throw new Error("Unexpected provider request"); }
            scriptedProviderCalls++; requests.push(structuredClone(context.messages));
            const result = reply([{ type: "text", text: "Scripted answer" }], responses.shift());
            result.provider = "clear-fixture"; result.model = "fixture";
            const stream = createAssistantMessageEventStream();
            queueMicrotask(() => { stream.push({ type: "done", reason: "stop", message: result }); stream.end(result); });
            return stream;
        },
    });
    const settings = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: Boolean(options.retry), maxRetries: 1, baseDelayMs: 1 } });
    const notices = [], confirmations = [];
    let host, shutdownCount = 0, generations = 0, switchAttempts = 0;
    const hooks = pi => {
        pi.on("session_before_switch", () => {
            switchAttempts++;
            return options.cancelSwitch || (options.cancelSecondSwitch && switchAttempts === 2) ? { cancel: true } : undefined;
        });
        pi.on("session_start", (event) => {
            if (event.reason === "resume" && options.startAppend) pi.appendEntry("fixture.start", { generation: generations });
            if (event.reason === "resume" && options.startAppendUndefined) pi.appendEntry("fixture.start.undef", undefined);
        });
        pi.on("session_shutdown", event => {
            if (event.reason !== "resume") return;
            if (options.shutdown === "always" || ((options.shutdown === "once" || options.shutdown === "thinking") && shutdownCount === 0)) {
                shutdownCount++;
                if (options.shutdown === "thinking") host.session.sessionManager.appendMessage(reply([{ type: "thinking", thinking: "newly appended thinking" }]));
                else pi.appendEntry("fixture.shutdown", { count: shutdownCount });
            }
        });
    };
    const factory = async target => {
        generations++;
        if (options.failCreate && generations === 2) throw new Error("Scripted runtime creation failure");
        const loader = new DefaultResourceLoader({ cwd: directory, agentDir: directory, settingsManager: settings, noExtensions: true,
            noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true, extensionFactories: [clearThinking, hooks], systemPrompt: "Offline fixture" });
        await loader.reload();
        const created = await createAgentSession({ cwd: directory, agentDir: directory, sessionManager: target.sessionManager,
            sessionStartEvent: target.sessionStartEvent, modelRuntime, model: modelRuntime.getModel("clear-fixture", "fixture"), thinkingLevel: "off",
            settingsManager: settings, resourceLoader: loader, noTools: "all" });
        return { ...created, services: { cwd: directory, agentDir: directory, modelRuntime, settingsManager: settings, resourceLoader: loader, diagnostics: [] }, diagnostics: [] };
    };
    const created = await factory({ sessionManager: SessionManager.open(file) });
    host = new AgentSessionRuntime(created.session, created.services, factory);
    const bind = async session => {
        if (options.tui) session.subscribe(event => { if (event.type === "entry_appended" && event.entry.type === "custom") options.tui.addCustomEntryToChat(event.entry); });
        await session.bindExtensions({ mode: "tui", onError: error => options.tui?.showExtensionError(error.extensionPath, error.error, error.stack), uiContext: {
        select: async (text, choices) => { confirmations.push(text); assert.deepEqual(choices, ["Cancel", "Clear permanently"]); return options.confirm === false ? "Cancel" : "Clear permanently"; },
        notify: (message, type) => { notices.push({ message, type }); if (options.notifyFails) throw new Error("notification sink unavailable"); options.tui?.showExtensionNotify(message, type); },
    }, commandContextActions: { waitForIdle: () => session.waitForIdle(), newSession: value => host.newSession(value),
        fork: (id, value) => host.fork(id, value), navigateTree: (id, value) => session.navigateTree(id, value),
        switchSession: (path, value) => options.tui ? options.tui.handleResumeSession(path, value) : host.switchSession(path, value), reload: () => session.reload() } });
    };
    host.setRebindSession(bind);
    if (anchor === null) host.session.sessionManager.resetLeaf(); else host.session.sessionManager.branch(anchor);
    host.session.refreshContext(); await bind(host.session);
    return { host, file, requests, notices, confirmations,
        get generations() { return generations; },
        run: () => host.session.extensionRunner.getCommand("clear-thinking").handler("", host.session.extensionRunner.createCommandContext()),
        text: () => readFileSync(file, "utf8") };
}
if (process.argv[3] !== "fixture-only") {
for (const anchor of ["assistant", "user", "custom", null]) {
    const f = await fixture(`anchor-${anchor}`, anchor);
    try {
        const old = f.host.session; await f.host.session.prompt("/clear-thinking");
        assert.notEqual(f.host.session, old);
        const checkpoint = f.host.session.sessionManager.getBranch().find(row => row.type === "custom" && row.customType === CHECKPOINT_TYPE);
        assert.equal(checkpoint.parentId, anchor);
        assert.equal(planCleanup(f.text()).counts.thinkingBlocks, 0); assert.equal(planCleanup(f.text()).counts.toolCallSignatures, 0);
        assert.deepEqual(f.host.session.sessionManager.getEntries(), planCleanup(f.text()).entries);
        assert.equal(JSON.stringify(f.host.session.messages).includes("private-thought"), false);
        assert.equal(JSON.stringify(f.host.session.messages).includes(CHECKPOINT_TYPE), false);
        assert.equal(JSON.stringify(f.host.session.messages).includes(COMMITTED_TYPE), false);
        assert.equal(f.host.session.sessionManager.getEntries().filter(row => row.customType === COMMITTED_TYPE).length, 1);
        assert.equal(f.host.session.model.id, "fixture"); assert.equal(f.host.session.thinkingLevel, "off");
        assert.ok(f.notices.at(-1).message.includes("Session reloaded")); assert.equal(f.confirmations.length, 1); cases++;
    } finally { await f.host.dispose(); }
}
for (const options of [{ shutdown: "once" }, { startAppend: true }, { startAppendUndefined: true }]) {
    const f = await fixture(`append-${JSON.stringify(options)}`, "user", options);
    try {
        await f.run(); assert.deepEqual(f.host.session.sessionManager.getEntries().map(row => JSON.parse(JSON.stringify(row))), planCleanup(f.text()).entries);
        assert.ok(f.notices.at(-1).message.includes("Session reloaded"));
        if (options.shutdown) assert.equal(f.generations, 3);
        if (options.startAppendUndefined) assert.equal(f.generations, 2); cases++;
    } finally { await f.host.dispose(); }
}
{
    const f = await fixture("in-memory-undefined-fields", "assistant");
    try {
        f.host.session.sessionManager.appendCustomMessageEntry("project-memory-startup", "snapshot", false, undefined);
        f.host.session.sessionManager.appendCustomEntry("fixture.undef", { kept: 1, dropped: undefined });
        await f.host.session.prompt("/clear-thinking");
        assert.equal(planCleanup(f.text()).counts.thinkingBlocks, 0);
        assert.equal(planCleanup(f.text()).counts.toolCallSignatures, 0);
        assert.ok(f.notices.at(-1).message.includes("Session reloaded"));
        assert.equal(f.generations, 2); cases++;
    } finally { await f.host.dispose(); }
}
for (const options of [{ shutdown: "always" }, { shutdown: "thinking" }, { cancelSwitch: true }]) {
    const f = await fixture(`failure-${JSON.stringify(options)}`, "assistant", options);
    try {
        if (options.cancelSwitch) await assert.rejects(f.run(), /Cleanup committed on disk.*refresh is incomplete/);
        else {
            await f.host.session.prompt("/clear-thinking");
            assert.ok(f.notices.at(-1).message.includes("Cleanup committed on disk, but post-commit refresh is incomplete"));
        }
        assert.equal(f.notices.some(row => row.message.includes("Session reloaded")), false);
        if (options.shutdown === "always") assert.equal(planCleanup(f.text()).entries.filter(row => row.customType === "fixture.shutdown").length, 2);
        if (options.shutdown === "thinking") assert.equal(planCleanup(f.text()).counts.thinkingBlocks, 1);
        else assert.equal(planCleanup(f.text()).counts.thinkingBlocks, 0); cases++;
    } finally { await f.host.dispose(); }
}
for (const options of [{ confirm: false }, { noTargets: true }]) {
    const f = await fixture(`no-write-${JSON.stringify(options)}`, "assistant", options);
    try { const before = f.text(); await f.run(); assert.equal(f.text(), before); assert.equal(f.generations, 1); cases++; }
    finally { await f.host.dispose(); }
}
const f = await fixture("final-error-hint", "assistant", { responses: ["Invalid signature in thinking block", undefined] });
try {
    await f.host.session.prompt("Trigger scripted signature error");
    const hints = f.host.session.sessionManager.getEntries().filter(row => row.type === "custom" && row.customType === HINT_TYPE);
    assert.equal(hints.length, 1);
    const source = f.host.session.sessionManager.getEntry(hints[0].data.sourceEntryId);
    assert.equal(source.message.errorMessage, "Invalid signature in thinking block");
    await f.host.session.prompt("New scripted success");
    assert.equal(f.requests.length, 2); assert.equal(JSON.stringify(f.requests).includes(HINT_TYPE), false); cases++;
} finally { await f.host.dispose(); }
const retry = await fixture("recovered-signature", "assistant", { retry: true, responses: ["Invalid thinking signature: overloaded", undefined] });
try {
    await retry.host.session.prompt("Trigger scripted recovery");
    assert.equal(retry.requests.length, 2);
    assert.equal(retry.host.session.sessionManager.getEntries().filter(row => row.customType === HINT_TYPE).length, 0); cases++;
} finally { await retry.host.dispose(); }
assert.equal(unexpectedProviderCalls, 0); assert.equal(fetchCalls, 0);
console.log(JSON.stringify({ version: VERSION, cases, scriptedProviderCalls, unexpectedProviderCalls, fetchCalls }));
}
