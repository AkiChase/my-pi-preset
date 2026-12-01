import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export const ENTRY_TYPE = "preset.response-trace.v1";

export interface TraceRecord {
    entryId: string;
    data: TraceData;
    preview: string;
}

function oneLine(value: string): string {
    return value.replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim();
}

function replyPreview(message: unknown): string {
    const rawMessage = message !== null && typeof message === "object" && (message as { type?: unknown }).type === "message" ?
        (message as { message?: unknown }).message : message;
    if (rawMessage === undefined || rawMessage === null || typeof rawMessage !== "object" || (rawMessage as { role?: unknown }).role !== "assistant") {
        return "(reply unavailable)";
    }
    const content = (rawMessage as { content?: unknown }).content;
    if (!Array.isArray(content)) return "(reply unavailable)";
    const text = content.filter((part): part is { type: "text"; text: string } =>
        part !== null && typeof part === "object" && (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string").map(part => part.text).join(" ");
    const tools = content.filter((part): part is { type: "toolCall"; name: string } =>
        part !== null && typeof part === "object" && (part as { type?: unknown }).type === "toolCall" &&
        typeof (part as { name?: unknown }).name === "string").map(part => part.name);
    const preview = oneLine(text);
    if (preview) return preview;
    return tools.length ? `→ ${oneLine(tools.join(", "))}` : "(empty reply)";
}

/** Read only the current branch, newest first; target messages supply display-only previews. */
export function collectRecords(manager: Pick<ExtensionContext["sessionManager"], "getBranch" | "getEntry">): TraceRecord[] {
    const records: TraceRecord[] = [];
    for (const entry of manager.getBranch().toReversed()) {
        if (entry.type !== "custom" || entry.customType !== ENTRY_TYPE) continue;
        const data = parseTraceData(entry.data);
        if (!data) continue;
        records.push({ entryId: entry.id, data, preview: replyPreview(manager.getEntry(data.targetEntryId)) });
    }
    return records;
}

export function traceJsonl(records: readonly TraceRecord[]): string {
    return records.map(({ data }) => JSON.stringify({ time: data.receivedAt, status: data.status,
        provider: data.provider, model: data.model, headers: data.headers, entryId: data.targetEntryId })).join("\n");
}

export interface TraceData {
    version: 1;
    targetEntryId: string;
    status: number;
    headers: Record<string, string>;
    provider: string;
    model: string;
    receivedAt: string;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** Ignore unknown or malformed extension entries rather than failing the whole picker. */
export function parseTraceData(value: unknown): TraceData | undefined {
    const data = record(value);
    if (!data || data.version !== 1 || typeof data.targetEntryId !== "string" ||
        typeof data.status !== "number" || !Number.isSafeInteger(data.status) || data.status < 100 || data.status > 599 ||
        typeof data.provider !== "string" || typeof data.model !== "string" ||
        typeof data.receivedAt !== "string" || Number.isNaN(Date.parse(data.receivedAt))) return undefined;
    const rawHeaders = record(data.headers);
    if (!rawHeaders || Object.entries(rawHeaders).some(([name, header]) =>
        typeof header !== "string" || name.trim() === "" || /[\r\n]/.test(name))) return undefined;
    return { version: 1, targetEntryId: data.targetEntryId, status: data.status,
        headers: { ...rawHeaders } as Record<string, string>, provider: data.provider,
        model: data.model, receivedAt: data.receivedAt };
}
