import test from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerResponseTrace } from "../index.ts";
import { parseConfig, type ConfigResult } from "../config.ts";
import { ENTRY_TYPE } from "../records.ts";

type Handler = (event: any, ctx: any) => void;

const RULES = parseConfig({ rules: [
    { name: "trace", when: { source: "response" }, operations: [{ mode: "last", from: "headers.x-trace-id", to: "trace" }] },
    { name: "version", when: { source: "provider_event", provider: "^google$" }, operations: [{ mode: "first", from: "modelVersion", to: "modelVersion" }] },
    { name: "finish", when: { source: "provider_event" }, operations: [{ mode: "append", from: "finish", to: "finish" }] },
    { name: "usage", when: { source: "message" }, operations: [{ mode: "last", from: "usage.output", to: "output" }] },
] });

function harness(config: ConfigResult = RULES) {
    const handlers = new Map<string, Handler>();
    const entries: { type: string; data: any }[] = [];
    const notices: string[] = [];
    const pi = {
        on(name: string, handler: Handler) { handlers.set(name, handler); return () => handlers.delete(name); },
        appendEntry(type: string, data: unknown) { entries.push({ type, data }); },
        registerCommand() {},
    } as unknown as ExtensionAPI;
    registerResponseTrace(pi, () => config);
    const ctx = { model: { provider: "ctx-provider", api: "ctx-api", id: "ctx-model" }, ui: { notify(text: string) { notices.push(text); } } };
    const emit = (name: string, event: any = {}) => handlers.get(name)?.(event, ctx);
    emit("session_start");
    return { entries, notices, emit };
}

const assistant = { role: "assistant", provider: "google", api: "google-generative-ai", model: "gemini", usage: { output: 7 } };
const event = (data: unknown) => ({ provider: "google", api: "google-generative-ai", model: "gemini", data });
function turn(h: ReturnType<typeof harness>, steps: () => void, id = "assistant-entry") {
    h.emit("turn_start");
    steps();
    h.emit("message_end", { message: assistant });
    h.emit("turn_end", { message: assistant, messageEntryId: id });
}

test("every attempt is recorded, even with no matching attributes", () => {
    const h = harness(parseConfig({}));
    turn(h, () => {
        h.emit("after_provider_response", { status: 429, headers: {} });
        h.emit("after_provider_response", { status: 200, headers: { "X-Request-ID": "r" } });
    });
    assert.deepEqual(h.entries.map(entry => entry.type), [ENTRY_TYPE, ENTRY_TYPE]);
    assert.deepEqual(h.entries.map(entry => [entry.data.status, entry.data.attributes]), [[429, {}], [200, {}]]);
    for (const entry of h.entries) {
        assert.equal(entry.data.version, 2);
        assert.equal(entry.data.targetEntryId, "assistant-entry");
        assert.deepEqual([entry.data.provider, entry.data.api, entry.data.model], ["google", "google-generative-ai", "gemini"]);
        assert.ok(Number.isFinite(Date.parse(entry.data.receivedAt)));
        assert.equal("truncated" in entry.data, false);
    }
});

test("provider events attach to the latest attempt; message fields only to the last", () => {
    const h = harness();
    turn(h, () => {
        h.emit("after_provider_response", { status: 429, headers: { "x-trace-id": "retry" } });
        h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "final" } });
        h.emit("provider_stream_event", event({ modelVersion: "v1" }));
        h.emit("provider_stream_event", event({ modelVersion: "v2", finish: "STOP" }));
    });
    assert.deepEqual(h.entries.map(entry => entry.data.attributes), [
        { trace: "retry" },
        { trace: "final", modelVersion: "v1", finish: ["STOP"], output: 7 },
    ]);
});

test("stream events after an error response start a new status-less attempt (Google retry)", () => {
    const h = harness();
    turn(h, () => {
        h.emit("after_provider_response", { status: 429, headers: { "x-trace-id": "failed" } });
        h.emit("after_provider_response", { status: 503, headers: {} });
        h.emit("provider_stream_event", event({ modelVersion: "gemini-001" }));
        h.emit("provider_stream_event", event({ finish: "STOP" }));
    });
    assert.deepEqual(h.entries.map(entry => [entry.data.status, entry.data.attributes]), [
        [429, { trace: "failed" }],
        [503, {}],
        [undefined, { modelVersion: "gemini-001", finish: ["STOP"], output: 7 }],
    ]);
});

test("out-of-range response status is stored as a status-less attempt", () => {
    const h = harness();
    turn(h, () => {
        h.emit("after_provider_response", { status: 0, headers: { "x-trace-id": "odd" } });
        h.emit("provider_stream_event", event({ finish: "STOP" }));
    });
    assert.equal(h.entries.length, 1);
    assert.equal("status" in h.entries[0]!.data, false);
    assert.deepEqual(h.entries[0]!.data.attributes, { trace: "odd", finish: ["STOP"], output: 7 });
});

test("provider events without an HTTP response create a status-less attempt", () => {
    const h = harness();
    turn(h, () => h.emit("provider_stream_event", event({ modelVersion: "gemini-2.5-pro-001" })));
    assert.equal(h.entries.length, 1);
    assert.equal("status" in h.entries[0]!.data, false);
    assert.deepEqual(h.entries[0]!.data.attributes, { modelVersion: "gemini-2.5-pro-001", output: 7 });
});

test("events outside the turn request window are ignored", () => {
    const h = harness();
    h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "idle-warming" } });
    turn(h, () => {
        h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "real" } });
        h.emit("message_end", { message: { role: "user" } });
        h.emit("provider_stream_event", event({ finish: "STOP" }));
    });
    assert.equal(h.entries.length, 1);
    h.emit("turn_start");
    h.emit("message_end", { message: assistant });
    h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "tool-time-warming" } });
    h.emit("provider_stream_event", event({ modelVersion: "late" }));
    h.emit("turn_end", { message: assistant, messageEntryId: "b" });
    assert.equal(h.entries.length, 1);
    assert.deepEqual(h.entries[0]!.data.attributes, { trace: "real", finish: ["STOP"], output: 7 });
});

test("a turn without attempts writes nothing; pending attempts do not leak into the next turn", () => {
    const h = harness();
    turn(h, () => {});
    assert.equal(h.entries.length, 0);
    h.emit("turn_start");
    h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "aborted" } });
    h.emit("turn_start");
    turn(h, () => h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "next" } }));
    assert.deepEqual(h.entries.map(entry => entry.data.attributes.trace), ["next"]);
});

test("invalid configuration pauses capture entirely", () => {
    const h = harness({ ok: false, error: "bad config" });
    turn(h, () => h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "one" } }));
    assert.equal(h.entries.length, 0);
    assert.match(h.notices[0]!, /invalid response-trace.json: bad config/);
});

test("throwing provider objects are skipped without failing the event", () => {
    const h = harness();
    const hostile = { get modelVersion() { throw new Error("boom"); } };
    turn(h, () => {
        h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "ok" } });
        h.emit("provider_stream_event", event(hostile));
    });
    assert.deepEqual(h.entries[0]!.data.attributes, { trace: "ok", output: 7 });
});

test("shutdown drops pending data and prevents writes after deactivation", () => {
    const h = harness();
    h.emit("turn_start");
    h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "old" } });
    h.emit("session_shutdown");
    h.emit("turn_end", { message: assistant, messageEntryId: "new" });
    turn(h, () => h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "late" } }));
    assert.equal(h.entries.length, 0);
});
