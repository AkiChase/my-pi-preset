import test from "node:test";
import assert from "node:assert/strict";
import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { collectRecords, ENTRY_TYPE, traceJsonl, type TraceRecord } from "../records.ts";

const data = { version: 2, targetEntryId: "assistant", status: 200, attributes: { "x-trace-id": "abc" },
    provider: "p", api: "a", model: "m", receivedAt: "2025-12-01T00:00:00.000Z" };
const custom = (id: string, value: unknown = data): SessionEntry => ({ type: "custom", id, parentId: null,
    timestamp: "2025-12-01T00:00:00.000Z", customType: ENTRY_TYPE, data: value } as SessionEntry);
const message = (content: unknown[]): SessionEntry => ({ type: "message", id: "assistant", parentId: null,
    timestamp: "2025-12-01T00:00:00.000Z", message: { role: "assistant", content } } as SessionEntry);

function manager(entries: SessionEntry[]): Pick<ExtensionContext["sessionManager"], "getBranch" | "getEntry"> {
    return { getBranch: () => entries, getEntry: id => entries.find(entry => entry.id === id) };
}

test("collects newest valid records from the branch and previews text or tool calls", () => {
    const entries = [custom("one"), custom("two", { ...data, attributes: { "x-trace-id": "def" } }),
        message([{ type: "text", text: " hello\n world " }]), custom("bad", { nope: true })];
    const records = collectRecords(manager(entries));
    assert.deepEqual(records.map(record => record.entryId), ["two", "one"]);
    assert.deepEqual(records[0]!.previews, ["hello world"]);
    const tools = collectRecords(manager([custom("one"), message([
        { type: "toolCall", name: "bash", arguments: { command: "npm test" } },
        { type: "toolCall", name: "read", arguments: { path: "README.md" } },
    ])]));
    assert.deepEqual(tools[0]!.previews, ['bash {"command":"npm test"}', 'read {"path":"README.md"}']);
    assert.deepEqual(collectRecords(manager([custom("one")]))[0]!.previews, ["(reply unavailable)"]);
});

test("long tool arguments are bounded per tool", () => {
    const records = collectRecords(manager([custom("one"), message([{ type: "toolCall", name: "bash", arguments: { command: "x".repeat(200) } }])]));
    assert.equal(Array.from(records[0]!.previews[0]!).length, 48);
    assert.match(records[0]!.previews[0]!, /^bash .*…$/);
});

test("serializes one JSON object per record in display order without preview text", () => {
    const records = collectRecords(manager([custom("one"), custom("two", { ...data, attributes: { "x-trace-id": "def" } }), message([])]));
    const lines = traceJsonl(records).split("\n").map(line => JSON.parse(line));
    assert.deepEqual(lines.map(line => line.entryId), ["assistant", "assistant"]);
    assert.deepEqual(lines.map(line => line.attributes), [{ "x-trace-id": "def" }, { "x-trace-id": "abc" }]);
    assert.deepEqual(Object.keys(lines[0]!), ["time", "status", "provider", "api", "model", "attributes", "entryId"]);
    assert.equal("preview" in lines[0]!, false);
    const synthetic = traceJsonl(collectRecords(manager([custom("s", { ...data, status: undefined, truncated: ["k"] })])));
    assert.deepEqual(JSON.parse(synthetic), { time: data.receivedAt, status: null, provider: "p", api: "a", model: "m",
        attributes: { "x-trace-id": "abc" }, truncated: ["k"], entryId: "assistant" });
});

test("empty selection serializes to an empty string", () => assert.equal(traceJsonl([]), ""));
