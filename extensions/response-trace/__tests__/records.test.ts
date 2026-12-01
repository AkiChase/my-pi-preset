import test from "node:test";
import assert from "node:assert/strict";
import { ENTRY_TYPE, parseTraceData } from "../records.ts";

const valid = { version: 1, targetEntryId: "a", status: 200, headers: { "x-trace-id": "t" },
    provider: "p", model: "m", receivedAt: "2025-12-01T00:00:00.000Z" };

test("validates persisted trace records", () => {
    assert.deepEqual(parseTraceData(valid), valid);
    for (const data of [null, {}, { ...valid, version: 2 }, { ...valid, status: 0 },
        { ...valid, headers: null }, { ...valid, headers: { "x-trace-id": 1 } }, { ...valid, receivedAt: "bad" }]) {
        assert.equal(parseTraceData(data), undefined);
    }
});

test("uses the namespaced versioned entry type", () => assert.equal(ENTRY_TYPE, "preset.response-trace.v1"));
