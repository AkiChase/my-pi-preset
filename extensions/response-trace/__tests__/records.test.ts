import test from "node:test";
import assert from "node:assert/strict";
import { ENTRY_TYPE, parseTraceData } from "../records.ts";

const valid = { version: 2, targetEntryId: "a", status: 200, attributes: { "x-trace-id": "t", usage: { input: 1 } },
    provider: "p", api: "x", model: "m", receivedAt: "2025-12-01T00:00:00.000Z" };

test("validates persisted v2 trace records", () => {
    assert.deepEqual(parseTraceData(valid), valid);
    const { status: _status, ...synthetic } = valid;
    assert.deepEqual(parseTraceData(synthetic), synthetic);
    assert.deepEqual(parseTraceData({ ...valid, truncated: ["k"] }), { ...valid, truncated: ["k"] });
    for (const data of [null, {}, { ...valid, version: 1 }, { ...valid, status: 0 }, { ...valid, status: "200" },
        { ...valid, attributes: null }, { ...valid, attributes: [] }, { ...valid, api: undefined },
        { ...valid, truncated: "k" }, { ...valid, truncated: [1] }, { ...valid, receivedAt: "bad" }]) {
        assert.equal(parseTraceData(data), undefined);
    }
});

test("v1 header records are not read", () => {
    assert.equal(parseTraceData({ version: 1, targetEntryId: "a", status: 200, headers: { "x-trace-id": "t" },
        provider: "p", model: "m", receivedAt: "2025-12-01T00:00:00.000Z" }), undefined);
});

test("uses the namespaced versioned entry type", () => assert.equal(ENTRY_TYPE, "preset.response-trace.v2"));
