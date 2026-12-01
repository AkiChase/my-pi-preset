import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const CONFIG_FILENAME = "response-trace.json";
export const DEFAULT_HEADERS = ["x-trace-id"] as const;

export interface TraceConfig {
    headers: readonly string[];
}

export type ConfigResult =
    | { ok: true; config: TraceConfig }
    | { ok: false; error: string };

export function parseConfig(value: unknown): ConfigResult {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return { ok: false, error: "expected a JSON object" };
    }
    const headers = (value as Record<string, unknown>).headers ?? DEFAULT_HEADERS;
    if (!Array.isArray(headers) || headers.length === 0 || headers.some(header =>
        typeof header !== "string" || header.trim() === "" || /[\r\n]/.test(header))) {
        return { ok: false, error: '"headers" must be a non-empty array of non-empty single-line strings' };
    }
    return { ok: true, config: { headers: [...new Set(headers.map(header => header.trim().toLowerCase()))] } };
}

export function loadConfig(agentDir = getAgentDir()): ConfigResult {
    let source: string;
    try {
        source = readFileSync(join(agentDir, CONFIG_FILENAME), "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return parseConfig({});
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    try {
        return parseConfig(JSON.parse(source));
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

/** Exported for focused registration tests; production uses the SDK's getAgentDir(). */
export type ConfigLoader = typeof loadConfig;
export type RegisterResponseTrace = (pi: ExtensionAPI, load?: ConfigLoader) => void;
