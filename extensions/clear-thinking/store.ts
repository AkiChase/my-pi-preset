import { constants, closeSync, fchmodSync, fchownSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { hasCleanup, planCleanup } from "./scrub.ts";

export interface FileSnapshot {
    path: string; text: string; hash: string; dev: number; ino: number;
    size: number; mode: number; uid: number; gid: number; mtimeMs: number; ctimeMs: number;
}
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function readSnapshot(path: string): FileSnapshot {
    const absolute = resolve(path);
    if (!lstatSync(absolute).isFile()) throw new Error("Session must be an existing regular file, not a symlink");
    const fd = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        const before = fstatSync(fd);
        if (!before.isFile() || before.nlink !== 1) throw new Error("Session must be an unshared regular file");
        const bytes = readFileSync(fd);
        const after = fstatSync(fd);
        const named = lstatSync(absolute);
        if (!named.isFile() || before.dev !== named.dev || before.ino !== named.ino || before.size !== after.size ||
            before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error("Session file changed while reading");
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        return { path: absolute, text, hash: digest(text), dev: after.dev, ino: after.ino, size: after.size,
            mode: after.mode, uid: after.uid, gid: after.gid, mtimeMs: after.mtimeMs, ctimeMs: after.ctimeMs };
    } finally { closeSync(fd); }
}

export function assertUnchanged(snapshot: FileSnapshot): void {
    const current = readSnapshot(snapshot.path);
    if (current.dev !== snapshot.dev || current.ino !== snapshot.ino || current.size !== snapshot.size ||
        current.mode !== snapshot.mode || current.uid !== snapshot.uid || current.gid !== snapshot.gid ||
        current.mtimeMs !== snapshot.mtimeMs || current.ctimeMs !== snapshot.ctimeMs || current.hash !== snapshot.hash) {
        throw new Error("Session changed; run /clear-thinking again to review a fresh preview");
    }
}

export interface CommitOperations {
    write(fd: number, text: string): void;
    flush(fd: number): void;
    rename(from: string, to: string): void;
}
const operations: CommitOperations = { write: (fd, text) => writeFileSync(fd, text, "utf8"), flush: fsyncSync, rename: renameSync };

/** Commit contains no await: an owned temporary file never contains the original thinking data. */
export function commitCleanup(snapshot: FileSnapshot, cleaned: string, admitted: () => boolean, io: CommitOperations = operations): boolean {
    if (!admitted()) throw new Error("Cleanup cancelled because the session changed");
    assertUnchanged(snapshot);
    if (cleaned === snapshot.text) return false;
    const original = planCleanup(snapshot.text);
    const next = planCleanup(cleaned);
    if (next.sessionId !== original.sessionId || hasCleanup(next.counts) || cleaned !== original.text) throw new Error("Invalid cleanup output");
    const temporary = join(dirname(snapshot.path), `.${basename(snapshot.path)}.clear-thinking-${randomUUID()}.tmp`);
    let fd: number | undefined;
    let owned = false;
    try {
        fd = openSync(temporary, "wx", 0o600);
        owned = true;
        io.write(fd, cleaned);
        const temporaryStat = fstatSync(fd);
        if (temporaryStat.uid !== snapshot.uid || temporaryStat.gid !== snapshot.gid) fchownSync(fd, snapshot.uid, snapshot.gid);
        fchmodSync(fd, snapshot.mode & 0o7777);
        io.flush(fd);
        closeSync(fd); fd = undefined;
        if (!admitted()) throw new Error("Cleanup cancelled because the session changed");
        assertUnchanged(snapshot);
        io.rename(temporary, snapshot.path);
        owned = false;
        return true;
    } finally {
        try { if (fd !== undefined) closeSync(fd); }
        finally { if (owned) unlinkSync(temporary); }
    }
}
