import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { pickHeaders } from "./capture.ts";
import { loadConfig, type ConfigLoader, type RegisterResponseTrace, type TraceConfig } from "./config.ts";
import { ENTRY_TYPE, type TraceData } from "./records.ts";
import { registerTraceCommand } from "./command.ts";

interface PendingResponse {
    status: number;
    headers: Record<string, string>;
    receivedAt: string;
}

export const registerResponseTrace: RegisterResponseTrace = (pi: ExtensionAPI, load: ConfigLoader = loadConfig) => {
    registerTraceCommand(pi);
    let active = false;
    let pending: PendingResponse[] = [];
    let config: TraceConfig | undefined;

    pi.on("session_start", (_event, ctx) => {
        active = true;
        pending = [];
        const result = load();
        if (result.ok) {
            config = result.config;
            return;
        }
        config = undefined;
        ctx.ui.notify(`Response Trace disabled: invalid response-trace.json: ${result.error}`, "warning");
    });

    pi.on("after_provider_response", (event, ctx) => {
        if (!active || !config) return;
        const headers = pickHeaders(config.headers, event.headers);
        if (headers) pending.push({ status: event.status, headers, receivedAt: new Date().toISOString() });
    });

    pi.on("turn_end", (event, ctx) => {
        if (!active) return;
        const responses = pending;
        pending = [];
        const assistant = event.message.role === "assistant" ? event.message : undefined;
        for (const response of responses) {
            const data: TraceData = {
                version: 1,
                targetEntryId: event.messageEntryId,
                status: response.status,
                headers: response.headers,
                provider: assistant?.provider ?? "",
                model: assistant?.model ?? "",
                receivedAt: response.receivedAt,
            };
            try {
                pi.appendEntry(ENTRY_TYPE, data);
            } catch (error) {
                ctx.ui.notify(`Response Trace could not save a record: ${error instanceof Error ? error.message : String(error)}`, "error");
            }
        }
    });

    pi.on("session_shutdown", () => {
        active = false;
        config = undefined;
        pending = [];
    });
}

export default registerResponseTrace;
