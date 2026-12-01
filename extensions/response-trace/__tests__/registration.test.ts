import test from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerResponseTrace } from "../index.ts";
import { ENTRY_TYPE } from "../records.ts";

type Handler = (event: any, ctx: any) => void;

function harness(config: any = { ok: true, config: { headers: ["x-trace-id"] } }) {
    const handlers = new Map<string, Handler>();
    const entries: { type: string; data: any }[] = [];
    const notices: string[] = [];
    const pi = {
        on(name: string, handler: Handler) { handlers.set(name, handler); return () => handlers.delete(name); },
        appendEntry(type: string, data: unknown) { entries.push({ type, data }); },
        registerCommand() {},
    } as unknown as ExtensionAPI;
    registerResponseTrace(pi, () => config);
    const ctx = { ui: { notify(text: string) { notices.push(text); } } };
    const emit = (name: string, event: any = {}) => handlers.get(name)!(event, ctx);
    emit("session_start");
    return { entries, notices, emit };
}

const assistant = { role: "assistant", provider: "test-provider", model: "test-model" };

test("persists matching responses with the turn's assistant entry id and model identity", () => {
    const h = harness();
    h.emit("after_provider_response", { status: 200, headers: { "X-Trace-ID": "one" } });
    h.emit("after_provider_response", { status: 429, headers: { "x-trace-id": "two" } });
    assert.equal(h.entries.length, 0);
    h.emit("turn_end", { message: assistant, messageEntryId: "assistant-entry" });
    assert.deepEqual(h.entries.map(entry => entry.type), [ENTRY_TYPE, ENTRY_TYPE]);
    assert.deepEqual(h.entries.map(entry => entry.data.status), [200, 429]);
    assert.deepEqual(h.entries.map(entry => entry.data.headers), [{ "x-trace-id": "one" }, { "x-trace-id": "two" }]);
    for (const entry of h.entries) {
        assert.equal(entry.data.version, 1);
        assert.equal(entry.data.targetEntryId, "assistant-entry");
        assert.equal(entry.data.provider, "test-provider");
        assert.equal(entry.data.model, "test-model");
        assert.ok(Number.isFinite(Date.parse(entry.data.receivedAt)));
    }
});

test("does not persist absent headers and clears pending data after each turn", () => {
    const h = harness();
    h.emit("after_provider_response", { status: 200, headers: { "x-request-id": "other" } });
    h.emit("turn_end", { message: assistant, messageEntryId: "a" });
    assert.equal(h.entries.length, 0);
    h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "one" } });
    h.emit("turn_end", { message: assistant, messageEntryId: "a" });
    h.emit("turn_end", { message: assistant, messageEntryId: "b" });
    assert.equal(h.entries.length, 1);
});

test("invalid configuration pauses capture without falling back to defaults", () => {
    const h = harness({ ok: false, error: "bad config" });
    h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "one" } });
    h.emit("turn_end", { message: assistant, messageEntryId: "a" });
    assert.equal(h.entries.length, 0);
    assert.match(h.notices[0], /invalid response-trace.json: bad config/);
});

test("shutdown drops pending data and prevents writes after deactivation", () => {
    const h = harness();
    h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "old" } });
    h.emit("session_shutdown");
    h.emit("turn_end", { message: assistant, messageEntryId: "new" });
    assert.equal(h.entries.length, 0);
    h.emit("after_provider_response", { status: 200, headers: { "x-trace-id": "late" } });
    h.emit("turn_end", { message: assistant, messageEntryId: "new" });
    assert.equal(h.entries.length, 0);
});
