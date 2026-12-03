import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILENAME, loadConfig, parseConfig, type TraceConfig } from "../config.ts";
import { MAX_APPEND_ITEMS, MAX_VALUE_LENGTH, applyRules, boundedJson, createAttempt, responseRoot } from "../capture.ts";

const rule = (operations: unknown[], when: Record<string, unknown> = { source: "provider_event" }) =>
    ({ rules: [{ name: "r", when, operations }] });
function compiled(value: unknown): TraceConfig {
    const result = parseConfig(value);
    assert.ok(result.ok, result.ok ? "" : result.error);
    return result.config;
}
const identity = { provider: "google", api: "google-generative-ai", model: "gemini-2.5-pro" };

test("configuration accepts rules only and reports rule locations", () => {
    assert.deepEqual(parseConfig({}), { ok: true, config: { rules: [] } });
    assert.deepEqual(parseConfig({ rules: [] }), { ok: true, config: { rules: [] } });
    const good = compiled({ rules: [{ name: "g", when: { source: "provider_event", provider: "^google$", model: "^gemini-", api: "generative" },
        operations: [{ mode: "first", from: "candidates.-1.finishReason", to: "finish" }] }] });
    assert.equal(good.rules[0]!.source, "provider_event");
    assert.deepEqual(good.rules[0]!.operations[0], { mode: "first", from: ["candidates", "-1", "finishReason"], to: "finish" });
    const cases: [unknown, RegExp][] = [
        [null, /config: expected an object/],
        [{ headers: ["x-trace-id"] }, /config: unknown field "headers"/],
        [{ rules: {} }, /config.rules: expected an array/],
        [{ rules: null }, /config.rules: expected an array/],
        [{ rules: [
            { name: "a", when: { source: "response" }, operations: [{ mode: "first", from: "a", to: "shared" }] },
            { name: "b", when: { source: "message" }, operations: [{ mode: "append", from: "b", to: "shared" }] },
        ] }, /rules\[1\].operations\[0\].mode: key "shared" already uses mode first/],
        [{ rules: [{ name: "r", operations: [{ mode: "last", from: "a", to: "a" }] }] }, /rules\[0\].when: expected an object/],
        [rule([{ mode: "last", from: "a", to: "a" }], { source: "request" }), /rules\[0\].when.source: expected one of/],
        [rule([{ mode: "last", from: "a", to: "a" }], { source: "response", provider: "(" }), /rules\[0\].when.provider: invalid regex/],
        [rule([{ mode: "last", from: "a", to: "a" }], { source: "response", stream: true }), /unknown field "stream"/],
        [rule([]), /rules\[0\].operations: expected a non-empty array/],
        [rule([{ mode: "copy", from: "a", to: "a" }]), /operations\[0\].mode: expected one of last, first, append/],
        [rule([{ mode: "last", from: "a.__proto__", to: "a" }]), /operations\[0\].from: invalid or unsafe JSON path/],
        [rule([{ mode: "last", from: "a.*", to: "a" }]), /invalid or unsafe JSON path/],
        [rule([{ mode: "last", from: "a", to: "__proto__" }]), /operations\[0\].to: unsafe key/],
        [rule([{ mode: "last", from: "a", to: "x\ny" }]), /operations\[0\].to: expected a single-line key/],
        [rule([{ mode: "last", from: "a", to: "k".repeat(129) }]), /single-line key/],
        [rule([{ mode: "last", from: "a", to: "k", keep_origin: true }]), /unknown field "keep_origin"/],
        [rule([{ mode: "last", from: "a", to: "k" }, { mode: "append", from: "b", to: "k" }]), /operations\[1\].mode: key "k" already uses mode last/],
    ];
    for (const [value, error] of cases) {
        const result = parseConfig(value);
        assert.equal(result.ok, false, JSON.stringify(value));
        if (!result.ok) assert.match(result.error, error);
    }
});

test("loadConfig reads an isolated agent directory without rewriting it", () => {
    const directory = mkdtempSync(join(tmpdir(), "response-trace-config-"));
    try {
        assert.deepEqual(loadConfig(directory), { ok: true, config: { rules: [] } });
        writeFileSync(join(directory, CONFIG_FILENAME), JSON.stringify(rule([{ mode: "last", from: "headers.x-trace-id", to: "trace" }], { source: "response" })));
        const loaded = loadConfig(directory);
        assert.ok(loaded.ok && loaded.config.rules.length === 1);
        writeFileSync(join(directory, CONFIG_FILENAME), "not json");
        const bad = loadConfig(directory);
        assert.ok(!bad.ok && /invalid JSON/.test(bad.error));
        assert.equal(readFileSync(join(directory, CONFIG_FILENAME), "utf8"), "not json");
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test("last overwrites, first keeps the first hit, append collects only hits", () => {
    const config = compiled(rule([
        { mode: "last", from: "modelVersion", to: "last" },
        { mode: "first", from: "modelVersion", to: "first" },
        { mode: "append", from: "candidates.0.finishReason", to: "finish" },
        { mode: "append", from: "missing", to: "never" },
    ]));
    const attempt = createAttempt(identity, 200);
    for (const event of [{ modelVersion: "v1" }, { modelVersion: "v2", candidates: [{ finishReason: "STOP" }] }, { modelVersion: "v3" }]) {
        applyRules(config, "provider_event", identity, event, attempt);
    }
    assert.deepEqual(attempt.attributes, { last: "v3", first: "v1", finish: ["STOP"] });
    assert.equal(attempt.truncated.size, 0);
});

test("first stores the first representable hit", () => {
    const config = compiled(rule([{ mode: "first", from: "v", to: "v" }]));
    const attempt = createAttempt(identity);
    for (const v of [Number.NaN, "kept", "later"]) applyRules(config, "provider_event", identity, { v }, attempt);
    assert.deepEqual(attempt.attributes, { v: "kept" });
});

test("rules match source and provider/model/api patterns independently", () => {
    const config = compiled({ rules: [
        { name: "event", when: { source: "provider_event", provider: "^google$", api: "^google-generative-ai$", model: "^gemini-" }, operations: [{ mode: "last", from: "v", to: "event" }] },
        { name: "other-model", when: { source: "provider_event", model: "^claude" }, operations: [{ mode: "last", from: "v", to: "claude" }] },
        { name: "response", when: { source: "response" }, operations: [{ mode: "last", from: "v", to: "response" }] },
    ] });
    const attempt = createAttempt(identity);
    applyRules(config, "provider_event", identity, { v: 1 }, attempt);
    applyRules(config, "message", identity, { v: 2 }, attempt);
    assert.deepEqual(attempt.attributes, { event: 1 });
});

test("response root lowercases header names and exposes status", () => {
    const config = compiled(rule([{ mode: "last", from: "headers.x-trace-id", to: "trace" }, { mode: "last", from: "status", to: "status" }], { source: "response" }));
    const attempt = createAttempt(identity, 429);
    applyRules(config, "response", identity, responseRoot(429, { "X-Trace-ID": "abc" }), attempt);
    assert.deepEqual(attempt.attributes, { trace: "abc", status: 429 });
});

test("values are bounded independent JSON copies and truncation is marked", () => {
    const long = "字".repeat(MAX_VALUE_LENGTH + 5);
    const bounded = boundedJson(long)!;
    assert.equal(Array.from(bounded.value as string).length, MAX_VALUE_LENGTH);
    assert.ok((bounded.value as string).endsWith("…") && bounded.truncated);
    const source = { nested: { a: 1 } };
    const copy = boundedJson(source)!;
    source.nested.a = 2;
    assert.deepEqual(copy, { value: { nested: { a: 1 } }, truncated: false });
    const big = boundedJson({ text: "x".repeat(MAX_VALUE_LENGTH) })!;
    assert.equal(typeof big.value, "string"); assert.ok(big.truncated);
    assert.equal(Array.from(big.value as string).length, MAX_VALUE_LENGTH);
    for (const value of [undefined, Number.NaN, Infinity, () => 1, 1n]) assert.equal(boundedJson(value), undefined);
    const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
    assert.equal(boundedJson(cyclic), undefined);
    assert.deepEqual(boundedJson(null), { value: null, truncated: false });

    const config = compiled(rule([{ mode: "append", from: "i", to: "items" }, { mode: "last", from: "text", to: "text" }]));
    const attempt = createAttempt(identity);
    for (let i = 0; i < MAX_APPEND_ITEMS + 3; i++) applyRules(config, "provider_event", identity, { i }, attempt);
    assert.equal((attempt.attributes.items as unknown[]).length, MAX_APPEND_ITEMS);
    applyRules(config, "provider_event", identity, { text: long }, attempt);
    assert.deepEqual([...attempt.truncated].sort(), ["items", "text"]);
    applyRules(config, "provider_event", identity, { text: "short" }, attempt);
    assert.deepEqual([...attempt.truncated], ["items"]);
});
