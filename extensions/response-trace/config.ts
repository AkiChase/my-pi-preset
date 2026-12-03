import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isObject } from "../shared/json-path/json.ts";
import { parsePath, type PathSegments } from "../shared/json-path/path.ts";

export const CONFIG_FILENAME = "response-trace.json";
export const SOURCES = ["response", "provider_event", "message"] as const;
export const MODES = ["last", "first", "append"] as const;
const BLOCKED_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const MAX_KEY_LENGTH = 128;

export type TraceSource = typeof SOURCES[number];
export type TraceMode = typeof MODES[number];

export interface TraceOperation {
    mode: TraceMode;
    from: PathSegments;
    /** Literal attribute key; never interpreted as a path. */
    to: string;
}

export interface TraceRule {
    name: string;
    source: TraceSource;
    provider?: RegExp;
    model?: RegExp;
    api?: RegExp;
    operations: readonly TraceOperation[];
}

export interface TraceConfig {
    rules: readonly TraceRule[];
}

export type ConfigResult =
    | { ok: true; config: TraceConfig }
    | { ok: false; error: string };

class ConfigError extends Error {}

function fail(location: string, message: string): never {
    throw new ConfigError(`${location}: ${message}`);
}

function object(value: unknown, location: string): Record<string, unknown> {
    if (!isObject(value)) fail(location, "expected an object");
    return value;
}

function keys(value: Record<string, unknown>, allowed: readonly string[], location: string): void {
    for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(location, `unknown field ${JSON.stringify(key)}`);
}

function text(value: unknown, location: string): string {
    if (typeof value !== "string" || value.trim() === "") fail(location, "expected a non-empty string");
    return value;
}

function pattern(value: unknown, location: string): RegExp {
    const source = text(value, location);
    try {
        return new RegExp(source, "u");
    } catch (error) {
        fail(location, `invalid regex: ${error instanceof Error ? error.message : String(error)}`);
    }
}

function operation(value: unknown, location: string, modes: Map<string, TraceMode>): TraceOperation {
    const input = object(value, location);
    keys(input, ["mode", "from", "to"], location);
    const mode = text(input.mode, `${location}.mode`) as TraceMode;
    if (!MODES.includes(mode)) fail(`${location}.mode`, `expected one of ${MODES.join(", ")}`);
    const from = parsePath(text(input.from, `${location}.from`));
    if (!from) fail(`${location}.from`, "invalid or unsafe JSON path");
    const to = text(input.to, `${location}.to`);
    if (to.length > MAX_KEY_LENGTH || /[\u0000-\u001f\u007f]/u.test(to)) fail(`${location}.to`, `expected a single-line key of at most ${MAX_KEY_LENGTH} characters`);
    if (BLOCKED_KEYS.has(to)) fail(`${location}.to`, `unsafe key ${JSON.stringify(to)}`);
    const previous = modes.get(to);
    if (previous && previous !== mode) fail(`${location}.mode`, `key ${JSON.stringify(to)} already uses mode ${previous}`);
    modes.set(to, mode);
    return { mode, from, to };
}

export function parseConfig(value: unknown): ConfigResult {
    try {
        const input = object(value, "config");
        keys(input, ["rules"], "config");
        const list = Object.hasOwn(input, "rules") ? input.rules : [];
        if (!Array.isArray(list)) fail("config.rules", "expected an array");
        const modes = new Map<string, TraceMode>();
        const rules = list.map((item, ruleIndex): TraceRule => {
            const location = `rules[${ruleIndex}]`;
            const rule = object(item, location);
            keys(rule, ["name", "when", "operations"], location);
            const name = text(rule.name, `${location}.name`);
            const when = object(rule.when, `${location}.when`);
            keys(when, ["source", "provider", "model", "api"], `${location}.when`);
            const source = text(when.source, `${location}.when.source`) as TraceSource;
            if (!SOURCES.includes(source)) fail(`${location}.when.source`, `expected one of ${SOURCES.join(", ")}`);
            const matchers: Partial<Record<"provider" | "model" | "api", RegExp>> = {};
            for (const field of ["provider", "model", "api"] as const) {
                if (Object.hasOwn(when, field)) matchers[field] = pattern(when[field], `${location}.when.${field}`);
            }
            if (!Array.isArray(rule.operations) || rule.operations.length === 0) fail(`${location}.operations`, "expected a non-empty array");
            const operations = rule.operations.map((entry, index) => operation(entry, `${location}.operations[${index}]`, modes));
            return { name, source, ...matchers, operations };
        });
        return { ok: true, config: { rules } };
    } catch (error) {
        if (error instanceof ConfigError) return { ok: false, error: error.message };
        throw error;
    }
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
        return { ok: false, error: `invalid JSON: ${error instanceof Error ? error.message : String(error)}` };
    }
}

/** Exported for focused registration tests; production uses the SDK's getAgentDir(). */
export type ConfigLoader = typeof loadConfig;
export type RegisterResponseTrace = (pi: ExtensionAPI, load?: ConfigLoader) => void;
