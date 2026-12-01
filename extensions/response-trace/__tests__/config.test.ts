import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILENAME, loadConfig, parseConfig } from "../config.ts";
import { pickHeaders } from "../capture.ts";

test("headers match case-insensitively and preserve configured spelling", () => {
    assert.deepEqual(pickHeaders(["x-trace-id"], { "X-Trace-ID": "abc" }), { "x-trace-id": "abc" });
    assert.deepEqual(pickHeaders(["X-Trace-Id", "x-request-id"], { "x-request-id": "r", "X-TRACE-ID": "t" }),
        { "X-Trace-Id": "t", "x-request-id": "r" });
    assert.equal(pickHeaders(["x-trace-id"], { "x-request-id": "r" }), undefined);
    assert.equal(pickHeaders(["x-trace-id"], {}), undefined);
});

test("configuration defaults, validates and reads an isolated agent directory", () => {
    assert.deepEqual(parseConfig({}), { ok: true, config: { headers: ["x-trace-id"] } });
    assert.deepEqual(parseConfig({ headers: [" X-Trace-ID ", "x-trace-id"] }),
        { ok: true, config: { headers: ["x-trace-id"] } });
    for (const value of [null, [], { headers: [] }, { headers: "x" }, { headers: [""] }, { headers: ["x\ny"] }]) {
        assert.equal(parseConfig(value).ok, false);
    }
    const directory = mkdtempSync(join(tmpdir(), "response-trace-config-"));
    try {
        assert.deepEqual(loadConfig(directory), { ok: true, config: { headers: ["x-trace-id"] } });
        writeFileSync(join(directory, CONFIG_FILENAME), '{"headers":["x-request-id"]}');
        assert.deepEqual(loadConfig(directory), { ok: true, config: { headers: ["x-request-id"] } });
        writeFileSync(join(directory, CONFIG_FILENAME), "not json");
        assert.equal(loadConfig(directory).ok, false);
        assert.equal(readFileSync(join(directory, CONFIG_FILENAME), "utf8"), "not json");
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
