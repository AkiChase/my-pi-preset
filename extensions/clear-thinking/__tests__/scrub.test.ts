import assert from "node:assert/strict";
import { it } from "node:test";
import { planCleanup, hasCleanup } from "../scrub.ts";
import { entry, header, jsonl, reply, signed } from "./fixtures.ts";

it("scrubs all branches and assistant context edits while preserving unrelated data", () => {
    const rows = [
        entry("u", null, { type: "message", message: { role: "user", content: "thinking signature", timestamp: 1 } }),
        entry("a", "u", { type: "message", message: reply(signed() as Parameters<typeof reply>[0]) }),
        entry("b", "u", { type: "message", message: reply([{ type: "thinking", thinking: "", redacted: true, thinkingSignature: "encrypted" }]) }),
        entry("c", "a", { type: "context_edit", targetId: "a", replacement: { content: signed() } }),
        entry("d", "c", { type: "custom", customType: "opaque", data: { content: signed() } }),
        entry("e", "d", { type: "compaction", summary: "Keep summary", firstKeptEntryId: "a", tokensBefore: 123 }),
        entry("f", "e", { type: "message", message: { role: "toolResult", toolCallId: "call", content: signed(), timestamp: 1 } }),
    ];
    const original = jsonl(...rows);
    const plan = planCleanup(original);
    assert.deepEqual(plan.counts, { thinkingBlocks: 3, redactedBlocks: 1, toolCallSignatures: 2, affectedEntries: 3, branches: 2 });
    const cleaned = planCleanup(plan.text);
    assert.equal(hasCleanup(cleaned.counts), false);
    assert.equal(cleaned.entries.length, rows.length);
    assert.deepEqual(cleaned.entries.map(row => [row.id, row.parentId]), rows.map(row => [row.id, row.parentId]));
    assert.equal(cleaned.entries[1].message && (cleaned.entries[1].message as ReturnType<typeof reply>).content[0].type, "text");
    assert.ok(plan.text.includes('"textSignature":"text-reference"'));
    assert.ok(plan.text.includes('"arguments":{"thoughtSignature":"keep-argument"}'));
    assert.deepEqual(cleaned.entries.slice(4), rows.slice(4));
    assert.equal((cleaned.entries[2].message as ReturnType<typeof reply>).content.length, 0);
});

it("preserves exact numeric lexemes, strings, unknown fields and untouched CRLF lines", () => {
    const prefix = JSON.stringify(header) + "\r\n";
    const raw = '{"type":"message","id":"a","parentId":null,"timestamp":"now","unknown":900719925474099312345,"message":{"role":"assistant","content":[{"type":"thinking","thinking":"secret"},{"type":"toolCall","id":"c","name":"x","arguments":{"huge":900719925474099312345,"float":0.10000000000000001,"text":"a,]\\\""},"thoughtSignature":"bad"},{"type":"text","text":"你好 👋"}]}}\r\n';
    const untouched = JSON.stringify(entry("b", "a", { type: "custom", customType: "foreign", data: signed() })) + "\r\n";
    const plan = planCleanup(prefix + raw + untouched);
    assert.ok(plan.text.startsWith(prefix)); assert.ok(plan.text.endsWith(untouched));
    assert.ok(plan.text.includes('"huge":900719925474099312345'));
    assert.ok(plan.text.includes('"unknown":900719925474099312345'));
    assert.ok(plan.text.includes('"float":0.10000000000000001'));
    assert.ok(plan.text.includes('"text":"你好 👋"'));
    assert.equal(hasCleanup(planCleanup(plan.text).counts), false);
});

it("handles tool signatures alone, multiple roots, strings and omitted context edits", () => {
    const plan = planCleanup(jsonl(
        entry("a", null, { type: "message", message: reply([{ type: "toolCall", id: "c", name: "x", arguments: {}, thoughtSignature: "" }]) }),
        entry("b", "a", { type: "context_edit", targetId: "a", replacement: { content: "Plain text" } }),
        entry("c", "b", { type: "context_edit", targetId: "a", replacement: null }),
        entry("d", null, { type: "custom", customType: "other-root" }),
    ));
    assert.equal(plan.counts.toolCallSignatures, 1);
    assert.equal(plan.counts.thinkingBlocks, 0);
    assert.equal(plan.counts.branches, 2);
    const noOp = jsonl(entry("x", null, { type: "message", message: reply() }));
    assert.equal(planCleanup(noOp).text, noOp);
});

it("refuses damaged JSONL, duplicate properties/IDs and invalid targets without leaking content", () => {
    const bad = [
        "private-secret", JSON.stringify({ ...header, version: 2 }), JSON.stringify({ ...header, timestamp: undefined }),
        jsonl(entry("a", null, { type: "message", message: reply() })) + '{"private-secret":',
        jsonl(entry("a", null, { type: "custom" }), entry("a", null, { type: "custom" })),
        jsonl(entry("a", "unknown", { type: "custom" })),
        jsonl(entry("a", null, { type: "context_edit", targetId: "missing", replacement: null })),
        jsonl(entry("a", null, { type: "message", message: { role: "assistant", content: "wrong" } })),
        JSON.stringify(header) + '\n{"type":"custom","id":"a","id":"b","parentId":null,"timestamp":"now"}\n',
    ];
    for (const source of bad) assert.throws(() => planCleanup(source), error => error instanceof Error && !error.message.includes("private-secret"));
});

it("refuses forward, self, sibling and non-editable context targets, including null replacements", () => {
    const a = entry("a", null, { type: "message", message: reply() });
    const edit = (id: string, parentId: string | null, targetId: string, replacement: unknown = null) =>
        entry(id, parentId, { type: "context_edit", targetId, replacement });
    for (const rows of [
        [edit("e", null, "a"), a],
        [edit("e", null, "e")],
        [a, entry("b", null, { type: "custom" }), edit("e", "b", "a")],
        [entry("b", null, { type: "custom" }), edit("e", "b", "b")],
        [a, edit("e", "a", "a", {})],
        [entry("u", null, { type: "message", message: { role: "user", content: "Keep" } }), edit("e", "u", "u", { content: 1 })],
    ]) assert.throws(() => planCleanup(jsonl(...rows)), /Invalid context edit/);
});

it("preserves user, tool and custom-message context edits exactly", () => {
    for (const fields of [
        { type: "message", message: { role: "user", content: "Keep" } },
        { type: "message", message: { role: "toolResult", content: [] } },
        { type: "custom_message", content: "Keep", customType: "other" },
    ]) {
        const source = jsonl(entry("a", null, fields), entry("e", "a", { type: "context_edit", targetId: "a", replacement: { content: signed() } }));
        assert.equal(planCleanup(source).text, source);
    }
});
