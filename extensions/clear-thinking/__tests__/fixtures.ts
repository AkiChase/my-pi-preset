import type { AssistantMessage } from "@earendil-works/pi-ai";
export const header = { type: "session", version: 3, id: "cleanup-fixture", cwd: "/tmp", timestamp: "2026-12-03T00:00:00.000Z" };
export const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
export function reply(content: AssistantMessage["content"] = [{ type: "text", text: "Answer" }], errorMessage?: string): AssistantMessage {
    return { role: "assistant", content, provider: "fixture", model: "fixture", api: "openai-responses", usage,
        stopReason: errorMessage ? "error" : "stop", ...(errorMessage ? { errorMessage } : {}), timestamp: 1 };
}
export function entry(id: string, parentId: string | null, fields: Record<string, unknown>): Record<string, unknown> {
    return { id, parentId, timestamp: "2026-12-03T00:00:00.000Z", ...fields };
}
export const jsonl = (...entries: Record<string, unknown>[]) => [header, ...entries].map(row => JSON.stringify(row)).join("\n") + "\n";
export const signed = () => [{ type: "thinking", thinking: "private-thought", thinkingSignature: "private-signature" },
    { type: "text", text: "Visible answer", textSignature: "text-reference" },
    { type: "toolCall", id: "call", name: "lookup", arguments: { thoughtSignature: "keep-argument" }, thoughtSignature: "private-tool-signature" }];
