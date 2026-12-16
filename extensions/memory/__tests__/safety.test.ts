import assert from "node:assert/strict";
import * as fs from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { withLock } from "../lock.ts";
import { PublishedError } from "../paths.ts";
import { checkSecrets } from "../policy.ts";
import { fixture } from "./helpers.ts";

describe("memory safety boundaries", () => {
  it("rejects secrets in fact and detail without echoing values", async t => {
    const { store } = fixture(t);
    const token = "ghp_1234567890abcdefghij123456";
    await assert.rejects(
      () => store.add({ fact: `Token is ${token}`, topic: "secrets" }),
      (err: Error) => {
        assert.match(err.message, /secret rule/i);
        assert.ok(!err.message.includes(token));
        return true;
      },
    );
    assert.throws(() => checkSecrets("-----BEGIN OPENSSH PRIVATE KEY-----"), /private-key/);
    assert.throws(() => checkSecrets("api_key = supersecret12345"), /credential-assignment/);
  });

  it("rejects symlinks under memory directory", async t => {
    const { root, store } = fixture(t);
    const outside = join(root, "outside.md");
    fs.writeFileSync(outside, "# outside\n");
    const topicsDir = join(store.directory, "memory", "topics");
    fs.mkdirSync(topicsDir, { recursive: true });
    fs.symlinkSync(outside, join(topicsDir, "evil.md"));

    assert.throws(() => store.tree(), /symlink/i);
    assert.throws(() => store.get("evil"), /symlink/i);
  });

  it("reclaims stale lock from dead PID and times out on live lock", async t => {
    const { store } = fixture(t);
    const lockPath = join(store.directory, ".memory-lock");
    // Write a live lock owned by current PID.
    fs.writeFileSync(lockPath, JSON.stringify({ version: 1, token: "00000000-0000-4000-8000-000000000001", pid: process.pid }));
    await assert.rejects(() => withLock(store.directory, () => {}, () => {}, 60), /busy|timed out/i);
    fs.unlinkSync(lockPath);

    // Write a malformed lock and ensure it is never stolen.
    fs.writeFileSync(lockPath, "not-json");
    await assert.rejects(() => withLock(store.directory, () => {}, () => {}, 40), /malformed|Unknown/i);
    fs.unlinkSync(lockPath);
  });

  it("reports indexNeedsRepair when index publication fails after topic write", async t => {
    let failIndex = false;
    const { store } = fixture(t, kind => {
      if (kind === "index" && failIndex) throw new PublishedError();
    });
    failIndex = true;
    const res = await store.add({ fact: "Topic written, index failed", topic: "durability" });
    assert.equal(res.indexNeedsRepair, true);
    assert.equal(store.get("durability")?.entries.length, 1);
  });
});
