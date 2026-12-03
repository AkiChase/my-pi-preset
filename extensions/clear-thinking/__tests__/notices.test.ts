import assert from "node:assert/strict";
import { it } from "node:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { HINT_TEXT, HINT_TYPE } from "../notices.ts";
import { reply } from "./fixtures.ts";
import { unitHost } from "./unit-host.ts";
async function finalMessage(host: ReturnType<typeof unitHost>, message: AssistantMessage) {
    await host.emit("message_start", { message });
    await host.emit("message_end", { message });
    const id = host.manager.appendMessage(message);
    await host.emit("turn_end", { message, messageEntryId: id, toolResultEntryIds: [], toolResults: [], turnIndex: 0 });
    return id;
}
const hints = (host: ReturnType<typeof unitHost>) => host.manager.getEntries().filter(row => row.type === "custom" && row.customType === HINT_TYPE);

it("only the settled final signature error gets one durable non-model-visible English hint", async () => {
    const host = unitHost();
    try {
        const message = reply([], "Invalid signature in thinking block");
        const original = structuredClone(message);
        const sourceEntryId = await finalMessage(host, message);
        assert.equal(hints(host).length, 0);
        const contextBefore = host.manager.buildSessionContext().messages;
        await host.emit("agent_settled", { aborted: false });
        assert.equal(hints(host).length, 1);
        assert.deepEqual((hints(host)[0] as { data: unknown }).data, { sourceEntryId, kind: "thinking-signature" });
        assert.deepEqual(host.manager.buildSessionContext().messages, contextBefore);
        assert.deepEqual(message, original);
        assert.equal(JSON.stringify(hints(host)).includes(message.errorMessage!), false);
        const component = host.renderers.get(HINT_TYPE)(hints(host)[0], {}, { fg: (_color: string, text: string) => text });
        assert.ok(component.render(120).join("\n").includes(HINT_TEXT));
        await host.emit("message_end", { message });
        await host.emit("turn_end", { message, messageEntryId: sourceEntryId });
        await host.emit("agent_settled", { aborted: false });
        assert.equal(hints(host).length, 1); assert.equal(host.switches, 0); assert.equal(host.confirmations.length, 0);
    } finally { host.dispose(); }
});

it("recovered failures, abort, new input and activation changes suppress pending hints", async () => {
    for (const event of ["recovered", "abort", "input", "session_before_tree", "session_before_switch", "session_shutdown", "session_start"]) {
        const host = unitHost();
        try {
            await finalMessage(host, reply([], "Invalid thought signature"));
            if (event === "recovered") await finalMessage(host, reply());
            else if (event !== "abort") await host.emit(event);
            await host.emit("agent_settled", { aborted: event === "abort" });
            assert.equal(hints(host).length, 0, event);
        } finally { host.dispose(); }
    }
});

it("ordinary errors and cited signatures in user/tool messages do not create hints", async () => {
    const host = unitHost();
    try {
        await finalMessage(host, reply([], "Invalid signature")); await host.emit("agent_settled", { aborted: false });
        for (const role of ["user", "toolResult"]) {
            const message = { role, content: "Invalid thinking signature" };
            await host.emit("message_end", { message }); await host.emit("agent_settled", { aborted: false });
        }
        assert.equal(hints(host).length, 0);
    } finally { host.dispose(); }
});

it("history is never replayed and official entry identity is required", async () => {
    const host = unitHost();
    try {
        const message = reply([], "thinking.signature: Field required"); host.manager.appendMessage(message);
        await host.emit("session_start"); await host.emit("agent_settled", { aborted: false }); assert.equal(hints(host).length, 0);
        await host.emit("message_end", { message }); await host.emit("agent_settled", { aborted: false }); assert.equal(hints(host).length, 0);
        await finalMessage(host, reply([], "invalid_encrypted_content")); await host.emit("agent_settled", { aborted: false }); assert.equal(hints(host).length, 1);
        await finalMessage(host, reply([], "Corrupted thoughtSignature")); await host.emit("agent_settled", { aborted: false }); assert.equal(hints(host).length, 2);
    } finally { host.dispose(); }
});

it("failed persistence falls back to a notification without rewriting the error or requesting anything", async () => {
    const host = unitHost();
    try {
        const message = reply([], "Invalid thinking signature"); await finalMessage(host, message);
        host.pi.appendEntry = () => { throw new Error("sink unavailable"); };
        await host.emit("agent_settled", { aborted: false });
        assert.equal(hints(host).length, 0); assert.equal(host.notifications.at(-1)!.message, HINT_TEXT);
        assert.equal(host.switches, 0); assert.equal(message.errorMessage, "Invalid thinking signature");
    } finally { host.dispose(); }
});
