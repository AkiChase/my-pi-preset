import type { JsonValue } from "../shared/json-path/json.ts";
import { getPath } from "../shared/json-path/path.ts";
import type { TraceConfig, TraceRule, TraceSource } from "./config.ts";

export const MAX_VALUE_LENGTH = 2048;
export const MAX_APPEND_ITEMS = 100;

export interface Identity {
    provider: string;
    api: string;
    model: string;
}

/** One provider attempt being accumulated before the turn's assistant entry exists. */
export interface Attempt {
    status?: number;
    receivedAt: string;
    identity: Identity;
    attributes: Record<string, JsonValue>;
    truncated: Set<string>;
}

export function createAttempt(identity: Identity, status?: number): Attempt {
    return { ...(status === undefined ? {} : { status }), receivedAt: new Date().toISOString(),
        identity, attributes: {}, truncated: new Set() };
}

function truncate(text: string): string {
    const characters = Array.from(text);
    return characters.length > MAX_VALUE_LENGTH ? `${characters.slice(0, MAX_VALUE_LENGTH - 1).join("")}…` : text;
}

/**
 * Convert a provider value into an independent, size-bounded JSON value at capture time,
 * so later mutation of provider-owned objects cannot alter the record.
 */
export function boundedJson(value: unknown): { value: JsonValue; truncated: boolean } | undefined {
    if (value === null || typeof value === "boolean") return { value, truncated: false };
    if (typeof value === "number") return Number.isFinite(value) ? { value, truncated: false } : undefined;
    if (typeof value === "string") {
        const bounded = truncate(value);
        return { value: bounded, truncated: bounded !== value };
    }
    if (typeof value !== "object") return undefined;
    let serialized: string | undefined;
    try { serialized = JSON.stringify(value); } catch { return undefined; }
    if (serialized === undefined) return undefined;
    if (Array.from(serialized).length > MAX_VALUE_LENGTH) return { value: truncate(serialized), truncated: true };
    return { value: JSON.parse(serialized) as JsonValue, truncated: false };
}

function matches(rule: TraceRule, source: TraceSource, identity: Identity): boolean {
    return rule.source === source && (!rule.provider || rule.provider.test(identity.provider)) &&
        (!rule.model || rule.model.test(identity.model)) && (!rule.api || rule.api.test(identity.api));
}

/** Apply every matching rule for one source object to the attempt, in configuration order. */
export function applyRules(config: TraceConfig, source: TraceSource, identity: Identity, root: unknown, attempt: Attempt): void {
    for (const rule of config.rules) {
        if (!matches(rule, source, identity)) continue;
        for (const operation of rule.operations) {
            const found = getPath(root, operation.from);
            if (!found.found) continue;
            const attributes = attempt.attributes;
            const key = operation.to;
            if (operation.mode === "first" && Object.hasOwn(attributes, key)) continue;
            const captured = boundedJson(found.value);
            if (!captured) continue;
            if (captured.truncated) attempt.truncated.add(key);
            else if (operation.mode === "last") attempt.truncated.delete(key);
            if (operation.mode !== "append") {
                attributes[key] = captured.value;
                continue;
            }
            const list = Object.hasOwn(attributes, key) && Array.isArray(attributes[key]) ? attributes[key] as JsonValue[] : [];
            if (list.length >= MAX_APPEND_ITEMS) { attempt.truncated.add(key); continue; }
            list.push(captured.value);
            attributes[key] = list;
        }
    }
}

/** Response rules read one stable root: status plus lowercase header names. */
export function responseRoot(status: number, headers: Record<string, string>): { status: number; headers: Record<string, string> } {
    const lowered: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers)) lowered[name.toLowerCase()] = value;
    return { status, headers: lowered };
}
