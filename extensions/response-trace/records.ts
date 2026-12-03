import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { JsonValue } from "../shared/json-path/json.ts";

export const ENTRY_TYPE = "preset.response-trace.v2";

export interface TraceRecord {
    entryId: string;
    data: TraceData;
    previews: readonly string[];
}

function oneLine(value: string): string {
    return stripTerminalSequences(value).replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim();
}

function truncatePreview(value: string, maximum = 48): string {
    const characters = Array.from(value);
    return characters.length > maximum ? `${characters.slice(0, maximum - 1).join("")}…` : value;
}

function replyPreviews(message: unknown): string[] {
    const rawMessage = message !== null && typeof message === "object" && (message as { type?: unknown }).type === "message" ?
        (message as { message?: unknown }).message : message;
    if (rawMessage === undefined || rawMessage === null || typeof rawMessage !== "object" || (rawMessage as { role?: unknown }).role !== "assistant") {
        return ["(reply unavailable)"];
    }
    const content = (rawMessage as { content?: unknown }).content;
    if (!Array.isArray(content)) return ["(reply unavailable)"];
    const text = content.filter((part): part is { type: "text"; text: string } =>
        part !== null && typeof part === "object" && (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string").map(part => part.text).join(" ");
    if (oneLine(text)) return [oneLine(text)];
    const tools = content.filter((part): part is { type: "toolCall"; name: string; arguments?: unknown } =>
        part !== null && typeof part === "object" && (part as { type?: unknown }).type === "toolCall" &&
        typeof (part as { name?: unknown }).name === "string").map(part => {
            let args = "";
            if (part.arguments !== undefined) {
                try { args = typeof part.arguments === "string" ? part.arguments : JSON.stringify(part.arguments); }
                catch { args = String(part.arguments); }
            }
            return truncatePreview(oneLine(`${part.name}${args ? ` ${args}` : ""}`));
        });
    return tools.length ? tools : ["(empty reply)"];
}

/** Read only the current branch, newest first; target messages supply display-only previews. */
export function collectRecords(manager: Pick<ExtensionContext["sessionManager"], "getBranch" | "getEntry">): TraceRecord[] {
    const records: TraceRecord[] = [];
    for (const entry of manager.getBranch().toReversed()) {
        if (entry.type !== "custom" || entry.customType !== ENTRY_TYPE) continue;
        const data = parseTraceData(entry.data);
        if (!data) continue;
        records.push({ entryId: entry.id, data, previews: replyPreviews(manager.getEntry(data.targetEntryId)) });
    }
    return records;
}

export function traceJsonl(records: readonly TraceRecord[]): string {
    return records.map(({ data }) => JSON.stringify({ time: data.receivedAt, status: data.status ?? null,
        provider: data.provider, api: data.api, model: data.model, attributes: data.attributes,
        ...(data.truncated ? { truncated: data.truncated } : {}), entryId: data.targetEntryId })).join("\n");
}

export interface TraceData {
    version: 2;
    targetEntryId: string;
    /** Absent when the attempt produced provider events without an HTTP response callback. */
    status?: number;
    provider: string;
    api: string;
    model: string;
    receivedAt: string;
    attributes: Record<string, JsonValue>;
    /** Attribute keys whose values were truncated or whose append list dropped items. */
    truncated?: string[];
}

const record = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** Ignore unknown or malformed extension entries rather than failing the whole picker. */
export function parseTraceData(value: unknown): TraceData | undefined {
    const data = record(value);
    if (!data || data.version !== 2 || typeof data.targetEntryId !== "string" ||
        typeof data.provider !== "string" || typeof data.api !== "string" || typeof data.model !== "string" ||
        typeof data.receivedAt !== "string" || Number.isNaN(Date.parse(data.receivedAt))) return undefined;
    if (data.status !== undefined && (typeof data.status !== "number" || !Number.isSafeInteger(data.status) || data.status < 100 || data.status > 599)) return undefined;
    const attributes = record(data.attributes);
    if (!attributes) return undefined;
    if (data.truncated !== undefined && (!Array.isArray(data.truncated) || data.truncated.some(key => typeof key !== "string"))) return undefined;
    return { version: 2, targetEntryId: data.targetEntryId, ...(data.status === undefined ? {} : { status: data.status as number }),
        provider: data.provider, api: data.api, model: data.model, receivedAt: data.receivedAt,
        attributes: { ...attributes } as Record<string, JsonValue>,
        ...(data.truncated === undefined ? {} : { truncated: [...data.truncated as string[]] }) };
}
