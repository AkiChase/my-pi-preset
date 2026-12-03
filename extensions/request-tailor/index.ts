import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadConfig, type ConfigLoader } from "./config.ts";
import { applyRules, normalizeHeaders } from "./engine.ts";
import { isObject } from "../shared/json-path/json.ts";
import type { RequestScope } from "./types.ts";

export type RegisterRequestTailor = (pi: ExtensionAPI, load?: ConfigLoader) => void;

function scopeFor(body: Record<string, unknown>, model: { provider: string; id: string } | undefined): RequestScope | undefined {
  if (!model) return undefined;
  return { provider: model.provider, model: typeof body.model === "string" && body.model.length > 0 ? body.model : model.id };
}

const register: RegisterRequestTailor = (pi, load = loadConfig) => {
  const rules = load();
  pi.on("before_provider_request", (event, ctx) => {
    if (!isObject(event.payload)) return undefined;
    const scope = scopeFor(event.payload, ctx.model);
    if (!scope) return undefined;
    const result = applyRules(event.payload, "body", rules, scope);
    return result.changed ? result.value : undefined;
  });
  pi.on("before_provider_headers", (event, ctx) => {
    const scope = scopeFor({}, ctx.model);
    if (!scope) return;
    const input = normalizeHeaders(event.headers);
    const result = applyRules(input, "headers", rules, scope);
    if (!result.changed) return;
    for (const name of Object.keys(event.headers)) delete event.headers[name];
    Object.assign(event.headers, result.value);
  });
};

export default register;
