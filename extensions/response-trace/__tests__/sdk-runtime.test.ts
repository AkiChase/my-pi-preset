import assert from "node:assert/strict";
import { it } from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import register from "../index.ts";
import { ENTRY_TYPE } from "../records.ts";

type Session = Awaited<ReturnType<typeof createAgentSession>>["session"];
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const responses: { status: number; headers: Record<string, string>; error?: boolean }[] = [];
const providerEvents: unknown[] = [];
const traceRules = { rules: [
    { name: "trace", when: { source: "response" }, operations: [{ mode: "last", from: "headers.x-trace-id", to: "trace" }] },
    { name: "version", when: { source: "provider_event", provider: "^trace-fixture$", api: "^openai-responses$" }, operations: [{ mode: "first", from: "modelVersion", to: "modelVersion" }] },
    { name: "stop", when: { source: "message" }, operations: [{ mode: "last", from: "stopReason", to: "stop" }] },
] };

async function withSession(run: (session: Session, file: string) => Promise<void>, config: unknown = traceRules) {
    const directory = mkdtempSync(join(tmpdir(), "response-trace-sdk-"));
    const previous = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = directory;
    const manager = SessionManager.create(directory, join(directory, "sessions"));
    if (config !== null) writeFileSync(join(directory, "response-trace.json"), JSON.stringify(config));
    let session: Session | undefined;
    try {
        const runtime = await ModelRuntime.create({ authPath: join(directory, "auth.json"), modelsPath: null,
            modelsStorePath: join(directory, "models-store.json"), refreshOnCreate: false, allowModelNetwork: false });
        runtime.registerProvider("trace-fixture", { api: "openai-responses", baseUrl: "http://offline.invalid", apiKey: "offline",
            models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], contextWindow: 400_000, maxTokens: 8192,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
            streamSimple: (_model, _context, options) => {
                const stream = createAssistantMessageEventStream();
                void (async () => {
                    const batch = responses.splice(0);
                    for (const response of batch) await options?.onResponse?.({ status: response.status, headers: response.headers }, _model);
                    for (const data of providerEvents.splice(0)) await options?.onProviderStreamEvent?.(data, _model);
                    const failed = batch.some(response => response.error);
                    const message: AssistantMessage = { role: "assistant", api: "openai-responses", provider: "trace-fixture", model: "fixture",
                        timestamp: Date.now(), usage, content: [{ type: "text", text: "Fixture answer" }], stopReason: failed ? "error" : "stop",
                        ...(failed ? { errorMessage: "Fixture provider failure" } : {}) };
                    stream.push({ type: "done", reason: "stop", message });
                    stream.end(message);
                })();
                return stream;
            },
        });
        const model = runtime.getModel("trace-fixture", "fixture") as Model<"openai-responses">;
        const settings = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
        const loader = new DefaultResourceLoader({ cwd: directory, agentDir: directory, settingsManager: settings,
            noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
            extensionFactories: [register], systemPrompt: "Offline fixture" });
        await loader.reload();
        const created = await createAgentSession({ cwd: directory, agentDir: directory, resourceLoader: loader, settingsManager: settings,
            modelRuntime: runtime, model, thinkingLevel: "off", sessionManager: manager, noTools: "all" });
        session = created.session;
        await session.bindExtensions({ mode: "print" });
        await run(session, manager.getSessionFile()!);
    } finally {
        session?.dispose();
        if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
        rmSync(directory, { recursive: true, force: true });
    }
}

it("actual AgentSession writes one attributed record per attempt beside the matching assistant message", async () => {
    await withSession(async (session, file) => {
        responses.push({ status: 200, headers: { "x-request-id": "not-selected" } });
        await session.prompt("without trace");
        responses.push({ status: 429, headers: { "x-trace-id": "retry-attempt" } },
            { status: 200, headers: { "X-Trace-Id": "final-attempt" } });
        providerEvents.push({ modelVersion: "fixture-001" }, { modelVersion: "fixture-002" });
        await session.prompt("with trace");
        const entries = readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line));
        const assistant = entries.filter(entry => entry.type === "message" && entry.message.role === "assistant");
        const traces = entries.filter(entry => entry.type === "custom" && entry.customType === ENTRY_TYPE);
        assert.equal(assistant.length, 2);
        assert.deepEqual(traces.map(entry => entry.data.targetEntryId), [assistant[0].id, assistant[1].id, assistant[1].id]);
        assert.deepEqual(traces.map(entry => entry.data.status), [200, 429, 200]);
        assert.deepEqual(traces.map(entry => entry.data.attributes), [
            { stop: "stop" },
            { trace: "retry-attempt" },
            { trace: "final-attempt", modelVersion: "fixture-001", stop: "stop" },
        ]);
        assert.deepEqual([traces[1].data.provider, traces[1].data.api, traces[1].data.model], ["trace-fixture", "openai-responses", "fixture"]);
        assert.equal(traces[1].parentId, assistant[1].id);
    });
});

it("provider events without an HTTP response still produce a status-less record", async () => {
    await withSession(async (session) => {
        providerEvents.push({ modelVersion: "ws-only" });
        await session.prompt("websocket-like");
        const entries = session.sessionManager.getEntries();
        const assistant = entries.find(entry => entry.type === "message" && entry.message.role === "assistant")!;
        const traces = entries.filter(entry => entry.type === "custom" && entry.customType === ENTRY_TYPE) as { data: Record<string, unknown> }[];
        assert.equal(traces.length, 1);
        assert.equal("status" in traces[0]!.data, false);
        assert.deepEqual(traces[0]!.data.attributes, { modelVersion: "ws-only", stop: "stop" });
        assert.equal(traces[0]!.data.targetEntryId, assistant.id);
    });
});

it("a retry whose success reports no HTTP response gets its own status-less record", async () => {
    await withSession(async (session) => {
        responses.push({ status: 429, headers: { "x-trace-id": "failed" } });
        providerEvents.push({ modelVersion: "retried" });
        await session.prompt("google-like retry");
        const traces = session.sessionManager.getEntries().filter(entry => entry.type === "custom" && entry.customType === ENTRY_TYPE) as { data: Record<string, unknown> }[];
        assert.deepEqual(traces.map(trace => [trace.data.status, trace.data.attributes]), [
            [429, { trace: "failed" }],
            [undefined, { modelVersion: "retried", stop: "stop" }],
        ]);
    });
});

it("final error responses are still recorded", async () => {
    await withSession(async (session) => {
        responses.push({ status: 500, headers: { "X-Trace-Id": "failed-request" }, error: true });
        await session.prompt("fail");
        const entries = session.sessionManager.getEntries();
        const assistant = entries.find(entry => entry.type === "message" && entry.message.role === "assistant")!;
        const traces = entries.filter(entry => entry.type === "custom" && entry.customType === ENTRY_TYPE) as { data: Record<string, unknown> }[];
        assert.equal(traces.length, 1);
        assert.equal(traces[0]!.data.status, 500);
        assert.deepEqual(traces[0]!.data.attributes, { trace: "failed-request", stop: "error" });
        assert.equal(traces[0]!.data.targetEntryId, assistant.id);
    });
});

it("missing configuration records empty attributes; legacy headers configuration disables capture", async () => {
    await withSession(async (session) => {
        responses.push({ status: 200, headers: { "x-trace-id": "ignored" } });
        await session.prompt("defaults");
        const traces = session.sessionManager.getEntries().filter(entry => entry.type === "custom" && entry.customType === ENTRY_TYPE) as { data: Record<string, unknown> }[];
        assert.deepEqual(traces.map(trace => trace.data.attributes), [{}]);
    }, null);
    await withSession(async (session) => {
        responses.push({ status: 200, headers: { "x-trace-id": "ignored" } });
        await session.prompt("legacy");
        assert.equal(session.sessionManager.getEntries().filter(entry => entry.type === "custom" && entry.customType === ENTRY_TYPE).length, 0);
    }, { headers: ["x-trace-id"] });
});
