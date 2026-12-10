import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { it } from "node:test";

it("actual isolated Pi host cleans/reopens branches and emits only final passive hints, with natural exit", () => {
    const directory = mkdtempSync(join(tmpdir(), "clear-thinking-sdk-"));
    const home = join(directory, "home"), agent = join(directory, "agent");
    mkdirSync(home); mkdirSync(agent);
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./sdk-host.mjs", import.meta.url)), directory], {
        cwd: directory, env: { ...process.env, HOME: home, PI_CODING_AGENT_DIR: agent }, encoding: "utf8", timeout: 30000,
    });
    writeFileSync(join(directory, "stdout.log"), result.stdout ?? "");
    writeFileSync(join(directory, "stderr.log"), result.stderr ?? "");
    assert.equal(result.error, undefined, `Host driver failed; evidence: ${directory}`);
    assert.equal(result.signal, null, `Host driver did not exit naturally; evidence: ${directory}`);
    assert.equal(result.status, 0, `${result.stderr}\nEvidence: ${directory}`);
    const summary = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
    assert.equal(summary.cases, 15); assert.equal(summary.unexpectedProviderCalls, 0); assert.equal(summary.fetchCalls, 0);
    assert.equal(summary.scriptedProviderCalls, 4);
    console.log(`Isolated host evidence: ${directory}`);
});
