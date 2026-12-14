import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { performSessionCd, type SessionCdRequest } from "./session-cd/controller.ts";
import { registerPromptCachePreservation } from "./session-cd/prompt-cache.ts";

export const SESSION_CD_REQUEST_EVENT = "session-cd:request";
export const SESSION_CD_ACCEPTED_EVENT = "session-cd:accepted";
export const SESSION_CD_INTERNAL_COMMAND = "__internal-cd";

export type { SessionCdRequest, SessionCdResult } from "./session-cd/controller.ts";
export { SESSION_CD_BASELINE, SESSION_CD_CHANGED } from "./session-cd/prompt-cache.ts";

interface RequestPayload extends SessionCdRequest { requestId: string }

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseRequest(value: unknown): RequestPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid session cd request");
  const raw = value as Record<string, unknown>;
  if (typeof raw.requestId !== "string" || !raw.requestId) throw new Error("Invalid session cd request id");
  if (typeof raw.targetDir !== "string" || !raw.targetDir.trim()) throw new Error("Session cd request requires targetDir");
  if (raw.resumePrompt !== undefined && typeof raw.resumePrompt !== "string") throw new Error("Session cd resumePrompt must be a string");
  return { requestId: raw.requestId, targetDir: raw.targetDir, ...(raw.resumePrompt !== undefined ? { resumePrompt: raw.resumePrompt } : {}) };
}

/**
 * Cross-extension trigger bridge. Resolution means the internal command was
 * accepted, not that the native session replacement finished: the old extension
 * runtime is intentionally invalid after that boundary and must not emit into it.
 */
export function requestSessionCd(pi: ExtensionAPI, request: SessionCdRequest, timeoutMs = 10_000): Promise<void> {
  if (typeof request.targetDir !== "string" || !request.targetDir.trim()) return Promise.reject(new Error("Session cd request requires targetDir"));
  if (request.resumePrompt !== undefined && typeof request.resumePrompt !== "string") return Promise.reject(new Error("Session cd resumePrompt must be a string"));
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      off();
      if (error) reject(error); else resolve();
    };
    const off = pi.events.on(SESSION_CD_ACCEPTED_EVENT, raw => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
      const payload = raw as Record<string, unknown>;
      if (payload.requestId !== requestId) return;
      if (typeof payload.error === "string") finish(new Error(payload.error));
      else finish();
    });
    const timer = setTimeout(() => finish(new Error("Session cd request was not accepted")), timeoutMs);
    timer.unref();
    try { pi.events.emit(SESSION_CD_REQUEST_EVENT, { ...request, requestId } satisfies RequestPayload); }
    catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
  });
}

export default function sessionCd(pi: ExtensionAPI): void {
  registerPromptCachePreservation(pi);
  let accepting = true;
  let retired = false;
  let switching = false;
  let replacementStarted = false;

  const emitAccepted = (requestId: string, error?: string) => {
    try { pi.events.emit(SESSION_CD_ACCEPTED_EVENT, { requestId, ...(error !== undefined ? { error } : {}) }); }
    catch { /* The command/UI outcome remains authoritative if the bridge sink fails. */ }
  };
  const retire = () => {
    if (retired) return;
    retired = true;
    accepting = false;
    offRequest();
  };
  const offRequest = pi.events.on(SESSION_CD_REQUEST_EVENT, raw => {
    if (!accepting) return;
    let request: RequestPayload;
    try { request = parseRequest(raw); }
    catch (error) {
      const requestId = raw && typeof raw === "object" && typeof (raw as { requestId?: unknown }).requestId === "string" ? (raw as { requestId: string }).requestId : undefined;
      if (requestId) emitAccepted(requestId, message(error));
      return;
    }
    if (switching) {
      emitAccepted(request.requestId, "A session directory switch is already in progress");
      return;
    }
    try {
      pi.sendUserMessage(`/${SESSION_CD_INTERNAL_COMMAND} ${JSON.stringify(request)}`, { expandPromptTemplates: true });
      emitAccepted(request.requestId);
    } catch (error) {
      emitAccepted(request.requestId, message(error));
    }
  });

  const safeNotify = (ctx: ExtensionCommandContext, text: string, level: "info" | "error") => {
    try { ctx.ui.notify(text, level); } catch { /* A stale/failed UI sink cannot drive the transaction. */ }
  };

  const run = async (request: SessionCdRequest, ctx: ExtensionCommandContext) => {
    if (switching || !accepting) {
      safeNotify(ctx, switching ? "A session directory switch is already in progress" : "Session cd is no longer active", "error");
      return;
    }
    switching = true;
    try {
      const result = await performSessionCd(pi, ctx, request);
      if (result.kind === "noop") safeNotify(ctx, `Already in ${result.cwd}; no session change was made.`, "info");
    } catch (error) {
      safeNotify(ctx, `Directory switch failed: ${message(error)}`, "error");
    } finally {
      switching = false;
      if (replacementStarted) retire();
    }
  };

  pi.registerCommand("cd", {
    description: "Change this session's working directory in place",
    handler: async (args, ctx) => { await run({ targetDir: args }, ctx); },
  });
  pi.registerCommand(SESSION_CD_INTERNAL_COMMAND, {
    description: "Internal session-cd request bridge",
    handler: async (args, ctx) => {
      let parsed: RequestPayload;
      try { parsed = parseRequest(JSON.parse(args)); }
      catch (error) {
        safeNotify(ctx, `Directory switch failed: ${message(error)}`, "error");
        return;
      }
      await run(parsed, ctx);
    },
  });

  pi.on("session_shutdown", event => {
    if (switching && event.reason === "resume") {
      replacementStarted = true;
      accepting = false;
      offRequest();
      return;
    }
    retire();
  });
}
