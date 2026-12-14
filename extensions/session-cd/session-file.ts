import { constants, closeSync, fchmodSync, fchownSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export interface SessionFileSnapshot {
  path: string;
  bytes: Buffer;
  header: Record<string, unknown>;
  entries: readonly unknown[];
  mode: number;
  uid: number;
  gid: number;
}

export interface SessionFileOperations {
  write(fd: number, bytes: Buffer): void;
  flush(fd: number): void;
  rename(from: string, to: string): void;
}

const operations: SessionFileOperations = {
  write: (fd, bytes) => writeFileSync(fd, bytes),
  flush: fsyncSync,
  rename: renameSync,
};

function decode(bytes: Buffer, label: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(`${label} is not valid UTF-8`);
  }
}

/** SessionManager persists JSON semantics: undefined object properties disappear. */
export function entriesMatchDisk(memory: readonly unknown[], disk: readonly unknown[]): boolean {
  if (memory.length !== disk.length) return false;
  for (let index = 0; index < memory.length; index++) {
    const current = memory[index];
    if (isDeepStrictEqual(current, disk[index])) continue;
    try {
      const serialized = JSON.stringify(current);
      if (serialized === undefined || !isDeepStrictEqual(JSON.parse(serialized), disk[index])) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function readSessionFile(path: string): SessionFileSnapshot {
  const absolute = resolve(path);
  let named;
  try { named = lstatSync(absolute); }
  catch { throw new Error("Session file does not exist or cannot be read"); }
  if (!named.isFile() || named.isSymbolicLink()) throw new Error("Session must be a regular file, not a symlink");
  const fd = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Session must be an unshared regular file");
    const bytes = readFileSync(fd);
    const after = fstatSync(fd);
    const current = lstatSync(absolute);
    if (after.size !== bytes.length || current.dev !== stat.dev || current.ino !== stat.ino ||
      after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) {
      throw new Error("Session file changed while reading");
    }
    const newline = bytes.indexOf(0x0a);
    const firstLine = newline === -1 ? bytes : bytes.subarray(0, newline);
    const parsed: unknown = JSON.parse(decode(firstLine, "Session header"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Session header must be a JSON object");
    const header = parsed as Record<string, unknown>;
    if (header.type !== "session") throw new Error('Session header type must be "session"');
    if (header.version !== 3) throw new Error("Session header version must be 3");
    if (typeof header.cwd !== "string") throw new Error("Session header cwd must be a string");
    const tail = newline === -1 ? Buffer.alloc(0) : bytes.subarray(newline + 1);
    const entries: unknown[] = [];
    if (tail.length > 0) {
      const lines = decode(tail, "Session entries").split("\n");
      if (lines.at(-1) === "") lines.pop();
      for (let index = 0; index < lines.length; index++) {
        if (lines[index] === "") throw new Error("Session file contains a blank entry line");
        try { entries.push(JSON.parse(lines[index])); }
        catch { throw new Error(`Session entry ${index + 1} is not valid JSON`); }
      }
    }
    return { path: absolute, bytes, header, entries, mode: stat.mode, uid: stat.uid, gid: stat.gid };
  } finally {
    closeSync(fd);
  }
}

export function validateSessionFile(ctx: ExtensionContext): SessionFileSnapshot {
  const file = ctx.sessionManager.getSessionFile();
  if (!file) throw new Error("This session has no persisted file to switch");
  const snapshot = readSessionFile(file);
  if (!entriesMatchDisk(ctx.sessionManager.getEntries(), snapshot.entries)) {
    throw new Error("Session memory and disk differ; reopen this session before changing directory");
  }
  return snapshot;
}

function cwdReplacement(firstLine: string, cwd: string): string {
  const pattern = /("cwd"\s*:\s*)"(?:\\.|[^"\\])*"/g;
  const matches = [...firstLine.matchAll(pattern)];
  if (matches.length !== 1) throw new Error("Session header must contain exactly one cwd field");
  return firstLine.replace(pattern, (_match, prefix: string) => `${prefix}${JSON.stringify(cwd)}`);
}

export function rewrittenSessionBytes(snapshot: SessionFileSnapshot, cwd: string): Buffer {
  const newline = snapshot.bytes.indexOf(0x0a);
  const firstLine = snapshot.bytes.subarray(0, newline === -1 ? snapshot.bytes.length : newline);
  const ending = newline === -1 ? Buffer.alloc(0) : snapshot.bytes.subarray(newline, newline + (snapshot.bytes[newline + 1] === 0x0d ? 2 : 1));
  const tail = newline === -1 ? Buffer.alloc(0) : snapshot.bytes.subarray(newline + ending.length);
  const replacement = cwdReplacement(decode(firstLine, "Session header"), cwd);
  return Buffer.concat([Buffer.from(replacement, "utf8"), ending, tail]);
}

export function assertSessionBytesUnchanged(snapshot: SessionFileSnapshot, expected: Buffer = snapshot.bytes): void {
  let current: Buffer;
  try { current = readFileSync(snapshot.path); }
  catch { throw new Error("Session file changed before the directory switch"); }
  if (!current.equals(expected)) throw new Error("Session file changed before the directory switch");
}

function writeSessionBytes(snapshot: SessionFileSnapshot, bytes: Buffer, io: SessionFileOperations): void {
  const temporary = join(dirname(snapshot.path), `.${basename(snapshot.path)}.session-cd-${randomUUID()}.tmp`);
  let fd: number | undefined;
  let owned = false;
  try {
    fd = openSync(temporary, "wx", 0o600);
    owned = true;
    io.write(fd, bytes);
    const stat = fstatSync(fd);
    if (stat.uid !== snapshot.uid || stat.gid !== snapshot.gid) fchownSync(fd, snapshot.uid, snapshot.gid);
    fchmodSync(fd, snapshot.mode & 0o7777);
    io.flush(fd);
    closeSync(fd);
    fd = undefined;
    io.rename(temporary, snapshot.path);
    owned = false;
  } finally {
    try { if (fd !== undefined) closeSync(fd); }
    finally { if (owned) unlinkSync(temporary); }
  }
}

/** Same-directory temporary file plus rename; the original is never truncated in place. */
export function atomicReplaceSessionBytes(snapshot: SessionFileSnapshot, bytes: Buffer, io: SessionFileOperations = operations): void {
  assertSessionBytesUnchanged(snapshot);
  writeSessionBytes(snapshot, bytes, io);
}

/** Rollback owns the original snapshot even if a failed host replacement changed the file. */
export function atomicRestoreSessionBytes(snapshot: SessionFileSnapshot, bytes: Buffer, io: SessionFileOperations = operations): void {
  writeSessionBytes(snapshot, bytes, io);
}
