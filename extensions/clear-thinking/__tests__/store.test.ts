import assert from "node:assert/strict";
import { it } from "node:test";
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, fsyncSync, linkSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertUnchanged, commitCleanup, readSnapshot, type CommitOperations } from "../store.ts";
import { planCleanup } from "../scrub.ts";
import { entry, jsonl, reply } from "./fixtures.ts";

const io: CommitOperations = { write: (fd, text) => writeFileSync(fd, text), flush: fsyncSync, rename: renameSync };
function fixture(run: (file: string, directory: string, original: string) => void): void {
    const directory = mkdtempSync(join(tmpdir(), "clear-thinking-store-"));
    const file = join(directory, "session.jsonl");
    const original = jsonl(entry("a", null, { type: "message", message: reply([{ type: "thinking", thinking: "secret", thinkingSignature: "private" }, { type: "text", text: "Visible" }]) }));
    writeFileSync(file, original, { mode: 0o640 });
    try { run(file, directory, original); } finally { rmSync(directory, { recursive: true, force: true }); }
}

it("atomically commits only scrubbed data, preserves permissions, and leaves no backup", () => fixture((file, directory, original) => {
    const snapshot = readSnapshot(file);
    const next = planCleanup(original).text;
    assert.equal(commitCleanup(snapshot, next, () => true), true);
    assert.equal(readFileSync(file, "utf8"), next);
    assert.equal(statSync(file).mode & 0o777, 0o640);
    assert.equal(statSync(file).uid, snapshot.uid);
    assert.equal(statSync(file).gid, snapshot.gid);
    assert.deepEqual(readdirSync(directory), ["session.jsonl"]);
}));

it("no-op does not change inode or mtime", () => fixture((file) => {
    const snapshot = readSnapshot(file);
    assert.equal(commitCleanup(snapshot, snapshot.text, () => true), false);
    assertUnchanged(snapshot);
}));

it("refuses stale files, cancellation, symlinks and hard links", () => fixture((file, directory, original) => {
    const snapshot = readSnapshot(file);
    assert.throws(() => commitCleanup(snapshot, planCleanup(original).text, () => false));
    writeFileSync(file, original + "\n");
    assert.throws(() => assertUnchanged(snapshot), /changed/);
    const alias = join(directory, "link.jsonl");
    symlinkSync(file, alias);
    assert.throws(() => readSnapshot(alias), /regular file/);
    assert.throws(() => readSnapshot(directory), /regular file/);
    assert.throws(() => readSnapshot(join(directory, "missing.jsonl")), /ENOENT/);
    const hard = join(directory, "hard.jsonl");
    linkSync(file, hard);
    assert.throws(() => readSnapshot(file), /unshared/);
}));

it("write, flush and rename failures preserve original data and clean owned temporary files", () => {
    for (const stage of ["write", "flush", "rename"] as const) fixture((file, directory, original) => {
        const snapshot = readSnapshot(file);
        const failing = { ...io, [stage]: () => { throw new Error(`${stage} failed`); } };
        assert.throws(() => commitCleanup(snapshot, planCleanup(original).text, () => true, failing), new RegExp(`${stage} failed`));
        assert.equal(readFileSync(file, "utf8"), original);
        assert.deepEqual(readdirSync(directory), ["session.jsonl"]);
    });
});

it("detects mutations or cancelled admission after writing temporary data", () => fixture((file, directory, original) => {
    const snapshot = readSnapshot(file);
    const raced: CommitOperations = { ...io, flush: fd => { fsyncSync(fd); writeFileSync(file, original + "\n"); } };
    assert.throws(() => commitCleanup(snapshot, planCleanup(original).text, () => true, raced), /changed/);
    assert.equal(readFileSync(file, "utf8"), original + "\n");
    assert.deepEqual(readdirSync(directory), ["session.jsonl"]);
}));

it("refuses an output that changes non-target data", () => fixture((file, directory, original) => {
    const output = planCleanup(original).text.replace("Visible", "Changed");
    assert.throws(() => commitCleanup(readSnapshot(file), output, () => true), /Invalid cleanup output/);
    assert.equal(readFileSync(file, "utf8"), original);
    assert.deepEqual(readdirSync(directory), ["session.jsonl"]);
}));

it("does not silently strip a BOM or accept invalid UTF-8 before a destructive commit", () => fixture((file, directory, original) => {
    writeFileSync(file, "\ufeff" + original);
    const snapshot = readSnapshot(file);
    assert.equal(snapshot.text, "\ufeff" + original);
    assert.throws(() => commitCleanup(snapshot, planCleanup(original).text, () => true), /Invalid session JSONL/);
    assert.equal(readFileSync(file, "utf8"), "\ufeff" + original);
    writeFileSync(file, Buffer.concat([Buffer.from(original), Buffer.from([0xff])]));
    assert.throws(() => readSnapshot(file), /encoded data/);
    assert.deepEqual(readdirSync(directory), ["session.jsonl"]);
}));

it("final cancellation preserves data and inode, and cleanup leaves unrelated temp files alone", () => fixture((file, directory, original) => {
    const unrelated = join(directory, ".session.jsonl.clear-thinking-unrelated.tmp");
    writeFileSync(unrelated, "not owned by this operation");
    const snapshot = readSnapshot(file);
    let calls = 0;
    assert.throws(() => commitCleanup(snapshot, planCleanup(original).text, () => ++calls === 1), /cancelled/);
    assertUnchanged(snapshot);
    assert.equal(readFileSync(unrelated, "utf8"), "not owned by this operation");
    assert.deepEqual(readdirSync(directory).sort(), [".session.jsonl.clear-thinking-unrelated.tmp", "session.jsonl"]);
}));

it("detects an inode replacement even when contents match", () => fixture((file, directory, original) => {
    const snapshot = readSnapshot(file);
    const replacement = join(directory, "replacement");
    writeFileSync(replacement, original);
    renameSync(replacement, file);
    assert.throws(() => commitCleanup(snapshot, planCleanup(original).text, () => true), /changed/);
    assert.equal(readFileSync(file, "utf8"), original);
    assert.deepEqual(readdirSync(directory), ["session.jsonl"]);
}));

it("preserves special permission bits rather than silently clearing them", () => fixture((file, _directory, original) => {
    chmodSync(file, 0o1640);
    const snapshot = readSnapshot(file);
    assert.equal(commitCleanup(snapshot, planCleanup(original).text, () => true), true);
    assert.equal(statSync(file).mode & 0o7777, snapshot.mode & 0o7777);
}));
