import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { applyRules as applyRulesUnsafe, createAttempt, responseRoot, type Attempt, type Identity } from "./capture.ts";
import { loadConfig, type ConfigLoader, type RegisterResponseTrace, type TraceConfig } from "./config.ts";
import { ENTRY_TYPE, type TraceData } from "./records.ts";
import { registerTraceCommand } from "./command.ts";

function contextIdentity(ctx: Pick<ExtensionContext, "model">): Identity {
    return { provider: ctx.model?.provider ?? "", api: ctx.model?.api ?? "", model: ctx.model?.id ?? "" };
}

/** Capture is diagnostic only: a provider object that throws while being read must not affect the request. */
function applyRules(...args: Parameters<typeof applyRulesUnsafe>): void {
    try { applyRulesUnsafe(...args); } catch { /* Skip this source object. */ }
}

export const registerResponseTrace: RegisterResponseTrace = (pi: ExtensionAPI, load: ConfigLoader = loadConfig) => {
    registerTraceCommand(pi);
    let config: TraceConfig | undefined;
    // Provider callbacks carry no request identity; only this turn's request window is attributed.
    let windowOpen = false;
    let attempts: Attempt[] = [];
    const reset = () => { windowOpen = false; attempts = []; };

    pi.on("session_start", (_event, ctx) => {
        reset();
        const result = load();
        if (result.ok) {
            config = result.config;
            return;
        }
        config = undefined;
        ctx.ui.notify(`Response Trace disabled: invalid response-trace.json: ${result.error}`, "warning");
    });

    pi.on("turn_start", () => {
        attempts = [];
        windowOpen = !!config;
    });

    pi.on("after_provider_response", (event, ctx) => {
        if (!config || !windowOpen) return;
        const identity = contextIdentity(ctx);
        const valid = Number.isSafeInteger(event.status) && event.status >= 100 && event.status <= 599;
        const attempt = createAttempt(identity, valid ? event.status : undefined);
        attempts.push(attempt);
        applyRules(config, "response", identity, responseRoot(event.status, event.headers), attempt);
    });

    pi.on("provider_stream_event", event => {
        if (!config || !windowOpen) return;
        const identity: Identity = { provider: event.provider, api: event.api, model: event.model };
        let attempt = attempts.at(-1);
        // Error responses end their attempt before any stream data; a later stream belongs to a retry
        // whose success may not report an HTTP response (Google only reports failed attempts).
        if (!attempt || (attempt.status !== undefined && attempt.status >= 400)) {
            attempt = createAttempt(identity);
            attempts.push(attempt);
        }
        applyRules(config, "provider_event", identity, event.data, attempt);
    });

    pi.on("message_end", event => {
        if (event.message.role === "assistant") windowOpen = false;
    });

    pi.on("turn_end", (event, ctx) => {
        const owned = attempts;
        reset();
        if (!config || !owned.length) return;
        const assistant = event.message.role === "assistant" ? event.message : undefined;
        if (assistant) {
            applyRules(config, "message", { provider: assistant.provider, api: assistant.api, model: assistant.model }, assistant, owned.at(-1)!);
        }
        for (const attempt of owned) {
            const data: TraceData = {
                version: 2,
                targetEntryId: event.messageEntryId,
                ...(attempt.status === undefined ? {} : { status: attempt.status }),
                provider: assistant?.provider ?? attempt.identity.provider,
                api: assistant?.api ?? attempt.identity.api,
                model: assistant?.model ?? attempt.identity.model,
                receivedAt: attempt.receivedAt,
                attributes: attempt.attributes,
                ...(attempt.truncated.size ? { truncated: [...attempt.truncated] } : {}),
            };
            try {
                pi.appendEntry(ENTRY_TYPE, data);
            } catch (error) {
                ctx.ui.notify(`Response Trace could not save a record: ${error instanceof Error ? error.message : String(error)}`, "error");
            }
        }
    });

    pi.on("session_shutdown", () => {
        config = undefined;
        reset();
    });
}

export default registerResponseTrace;
