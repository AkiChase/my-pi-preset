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

async function withSession(run: (session: Session, file: string) => Promise<void>, headers?: string[]) {
    const directory = mkdtempSync(join(tmpdir(), "response-trace-sdk-"));
    const previous = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = directory;
    const manager = SessionManager.create(directory, join(directory, "sessions"));
    if (headers) writeFileSync(join(directory, "response-trace.json"), JSON.stringify({ headers }));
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

it("actual AgentSession writes response headers to JSONL beside the matching assistant message", async () => {
    await withSession(async (session, file) => {
        responses.push({ status: 200, headers: { "x-request-id": "not-selected" } });
        await session.prompt("without trace");
        responses.push({ status: 429, headers: { "x-trace-id": "retry-attempt" } },
            { status: 200, headers: { "X-Trace-Id": "final-attempt" } });
        await session.prompt("with trace");
        const entries = readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line));
        const assistant = entries.filter(entry => entry.type === "message" && entry.message.role === "assistant");
        const traces = entries.filter(entry => entry.type === "custom" && entry.customType === ENTRY_TYPE);
        assert.equal(assistant.length, 2);
        assert.deepEqual(traces.map(entry => entry.data.targetEntryId), [assistant[1].id, assistant[1].id]);
        assert.deepEqual(traces.map(entry => entry.data.status), [429, 200]);
        assert.deepEqual(traces.map(entry => entry.data.headers), [{ "x-trace-id": "retry-attempt" }, { "x-trace-id": "final-attempt" }]);
        assert.equal(traces[0].data.provider, "trace-fixture");
        assert.equal(traces[0].data.model, "fixture");
        assert.equal(traces[0].parentId, assistant[1].id);
    });
});

it("final error responses still persist their trace id", async () => {
    await withSession(async (session) => {
        responses.push({ status: 500, headers: { "X-Trace-Id": "failed-request" }, error: true });
        await session.prompt("fail");
        const entries = session.sessionManager.getEntries();
        const assistant = entries.find(entry => entry.type === "message" && entry.message.role === "assistant")!;
        const traces = entries.filter(entry => entry.type === "custom" && entry.customType === ENTRY_TYPE);
        assert.equal(traces.length, 1);
        assert.equal((traces[0] as { data: { status: number } }).data.status, 500);
        assert.equal((traces[0] as { data: { targetEntryId: string } }).data.targetEntryId, assistant.id);
    });
});

it("configured header names are honored by the actual registered extension", async () => {
    await withSession(async (session) => {
        responses.push({ status: 200, headers: { "x-trace-id": "not-selected", "X-Request-ID": "selected" } });
        await session.prompt("custom list");
        const entries = session.sessionManager.getEntries();
        const assistant = entries.find(entry => entry.type === "message" && entry.message.role === "assistant")!;
        const traces = entries.filter(entry => entry.type === "custom" && entry.customType === ENTRY_TYPE);
        assert.equal(traces.length, 1);
        assert.deepEqual((traces[0] as { data: { headers: Record<string, string> } }).data.headers, { "x-request-id": "selected" });
        assert.equal((traces[0] as { data: { targetEntryId: string } }).data.targetEntryId, assistant.id);
    }, ["x-request-id"]);
});
