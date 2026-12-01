export const ENTRY_TYPE = "preset.response-trace.v1";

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
