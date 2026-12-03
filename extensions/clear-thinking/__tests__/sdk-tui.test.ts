import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { it } from "node:test";
import { COMMITTED_TYPE } from "../session.ts";
import { planCleanup } from "../scrub.ts";
function run(mode: string) {
    const directory = mkdtempSync(join(tmpdir(), "clear-thinking-native-tui-"));
    const home = join(directory, "home"), agent = join(directory, "agent"); mkdirSync(home); mkdirSync(agent);
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./sdk-tui-host.mjs", import.meta.url)), directory, "fixture-only", mode], {
        cwd: directory, env: { ...process.env, HOME: home, PI_CODING_AGENT_DIR: agent }, encoding: "utf8", timeout: 30000,
    });
    writeFileSync(join(directory, "stdout.log"), result.stdout ?? ""); writeFileSync(join(directory, "stderr.log"), result.stderr ?? "");
    assert.equal(result.error, undefined, `Evidence: ${directory}`); assert.equal(result.signal, null, `Evidence: ${directory}`);
    console.log(`Native TUI evidence (${mode}): ${directory}`);
    return { directory, result };
}
it("actual prompt + native TUI resume wrapper reports expected postcommit failures without fatal exit", () => {
    const { result, directory } = run("expected");
    assert.equal(result.status, 0, `${result.stderr}\nEvidence: ${directory}`);
    const summary = JSON.parse(result.stdout.trim().split("\n").at(-1)!);
    assert.equal(summary.nativeCases, 5); assert.equal(summary.stops, 0);
    assert.equal(summary.fetchCalls, 0); assert.equal(summary.unexpectedProviderCalls, 0); assert.equal(summary.scriptedProviderCalls, 0);
});
it("native pre-context runtime failure may exit, but the committed-disk warning is already rendered and durable", () => {
    const { result, directory } = run("fatal");
    // Negative control: the installed host, not this extension, intentionally calls process.exit(1).
    assert.equal(result.status, 1, `${result.stderr}\nEvidence: ${directory}`);
    assert.ok(result.stdout.includes("Cleanup committed on disk. If session refresh fails"));
    assert.ok(result.stdout.includes("Failed to resume session: Scripted runtime creation failure"));
    assert.ok(result.stdout.includes('"stop":"transcript"'));
    const disk = planCleanup(readFileSync(join(directory, "native-fatal-create/session.jsonl"), "utf8"));
    assert.equal(disk.counts.thinkingBlocks, 0); assert.equal(disk.counts.toolCallSignatures, 0);
    assert.equal(disk.entries.filter(row => row.customType === COMMITTED_TYPE).length, 1);
});
