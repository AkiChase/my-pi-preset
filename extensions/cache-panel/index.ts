import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { runOverlay } from "../shared/interaction/overlay.ts";
import { layoutError, loadNativeLayout } from "../shared/scroll-panel/native-layout.ts";
import type { NativeLayout } from "../shared/scroll-panel/native-layout.ts";
import { ENTRY_TYPE, parseTraceData, type TraceData } from "../response-trace/records.ts";
import { deriveRequests } from "../shared/cache-stats/derive.ts";
import { formatTokens } from "../shared/cache-stats/format.ts";
import { CachePanel } from "./panel.ts";
import type { PanelAction } from "./panel.ts";
import { sanitize } from "./detail.ts";
import type { CacheDetailContext, CacheSnapshot } from "./detail.ts";

export interface CacheCommandOptions {
  /** Injectable for offline tests; production always uses the shared native owner. */
  loadLayout?: () => Promise<NativeLayout>;
}
function oneLine(value: unknown): string {
  return sanitize(value).replace(/[\r\n\t]/gu, " ");
}
function summary(snapshot: CacheSnapshot): string {
  const totals = snapshot.records.reduce((sum, record) => ({ read: sum.read + record.usage.cacheRead, write: sum.write + record.usage.cacheWrite, input: sum.input + record.usage.input }), { read: 0, write: 0, input: 0 });
  return `Cache · ${snapshot.records.length} 次请求 · read ${formatTokens(totals.read)} · write ${formatTokens(totals.write)} · input ${formatTokens(totals.input)} · 异常 ${snapshot.records.filter(record => record.kind === "lost").length}`;
}

/** Capture one current-branch snapshot. This is the command owner's only session read. */
export function loadCacheSnapshot(ctx: Pick<ExtensionCommandContext, "sessionManager">, branch: string): CacheSnapshot {
  const entries = ctx.sessionManager.getBranch();
  const records = deriveRequests(entries);
  const traces = new Map<string, { data: TraceData; entry: typeof entries[number] }[]>();
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== ENTRY_TYPE) continue;
    const data = parseTraceData(entry.data);
    if (data) {
      const group = traces.get(data.targetEntryId) ?? [];
      group.push({ data, entry });
      traces.set(data.targetEntryId, group);
    }
  }
  let assistantPosition = -1, userText = "", previousValid: CacheSnapshot["records"][number] | undefined, baselinePosition = -1;
  const details: CacheDetailContext[] = [];
  for (let position = 0; position < entries.length; position++) {
    const entry = entries[position]!;
    if (entry.type === "message" && entry.message.role === "user") {
      const content = entry.message.content;
      userText = typeof content === "string" ? content : Array.isArray(content) ? content.filter((part): part is Extract<(typeof content)[number], { type: "text" }> => part?.type === "text" && typeof part.text === "string").map(part => part.text).join(" ") : "";
    }
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    assistantPosition++;
    const record = records[assistantPosition];
    if (!record || record.entryId !== entry.id) continue;
    const group = traces.get(entry.id) ?? [];
    const trace = group[0];
    details.push({ entry, userText, previousValid, sinceBase: entries.slice(baselinePosition + 1, position), ...(trace ? { trace: trace.data, traceEntry: trace.entry, additionalTraces: group.slice(1) } : {}) });
    if (record.kind !== "error") { previousValid = record; baselinePosition = position; }
  }
  return { branch: oneLine(branch), records, details };
}

/** Register one activation-owned, single-interaction command. */
export function registerCacheCommand(pi: ExtensionAPI, options: CacheCommandOptions = {}): { close: () => void } {
  const loadLayout = options.loadLayout ?? loadNativeLayout;
  let operation: object | undefined;
  let closePanel: (() => void) | undefined;
  function close(): void {
    operation = undefined;
    const owned = closePanel; closePanel = undefined; owned?.();
  }
  pi.registerCommand("cache", {
    description: "Inspect per-request cache usage for the current branch",
    handler: async (_args, ctx) => {
      if (operation) { ctx.ui.notify("Cache interaction already open.", "warning"); return; }
      const token = {}; operation = token;
      const cwd = ctx.cwd;
      const manager = ctx.sessionManager;
      const sessionId = manager.getSessionId();
      let active = true;
      const check = () => { if (!active || operation !== token || ctx.cwd !== cwd || ctx.sessionManager !== manager || manager.getSessionId() !== sessionId) throw new Error("Cache interaction is closed."); };
      const notify = (text: string, type: "info" | "warning" | "error" = "info") => { check(); ctx.ui.notify(oneLine(text), type); check(); };
      try {
        let snapshot: CacheSnapshot;
        try { snapshot = loadCacheSnapshot(ctx, ctx.sessionManager.getLeafId() ?? ""); }
        catch (error) { check(); notify(`Cache unavailable: ${oneLine(error instanceof Error ? error.message : String(error))}`, "error"); return; }
        check();
        if (ctx.mode !== "tui" || !ctx.hasUI) { notify(summary(snapshot)); return; }
        let layout: NativeLayout;
        try { layout = await loadLayout(); } catch (error) { check(); notify(layoutError(error, "Cache").message, "error"); return; }
        check();
        let panel: CachePanel | undefined;
        let ended = false, interactionSignal: AbortSignal | undefined, reloadSeq = 0;
        const controller = new AbortController();
        closePanel = () => controller.abort();
        const current = () => { try { check(); return true; } catch { return false; } };
        const live = () => !ended && !controller.signal.aborted && !interactionSignal?.aborted && current();
        const onAction = (action: PanelAction) => {
          if (action.kind === "close") { controller.abort(); return; }
          if (!live()) return;
          const seq = ++reloadSeq;
          // Deferred: handleInput/render never scan the session.
          void Promise.resolve().then(() => {
            if (!live() || seq !== reloadSeq) return;
            const next = loadCacheSnapshot(ctx, ctx.sessionManager.getLeafId() ?? "");
            if (live() && seq === reloadSeq) panel?.update(next);
          }).catch(error => {
            if (live() && seq === reloadSeq) {
              panel?.reloadFailed();
              notify(`Cache reload failed: ${oneLine(error instanceof Error ? error.message : String(error))}`, "error");
            }
          });
        };
        const result = await runOverlay<void>(ctx, {
          signal: controller.signal, isCurrent: current,
          overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left", margin: 0 },
          create(tui, theme, _keys, interaction) {
            interactionSignal = interaction.signal;
            panel = new CachePanel({ snapshot, theme, tui, layout, onAction, unavailable: error => { if (live()) { try { ctx.ui.notify(error.message, "error"); } catch { /* host closing */ } } } });
            return panel;
          },
        });
        ended = true;
        if (result.kind === "error") throw result.error;
        if (operation === token) closePanel = undefined;
      } catch (error) {
        if (operation === token && active && ctx.cwd === cwd) {
          try { check(); ctx.ui.notify(`Cache unavailable: ${oneLine(error instanceof Error ? error.message : String(error))}`, "error"); } catch { /* retired */ }
        }
      } finally {
        if (operation === token) { operation = undefined; closePanel = undefined; }
        active = false;
      }
    },
  });
  pi.on("session_start", () => close());
  pi.on("session_shutdown", () => close());
  return { close };
}

export default function cachePanel(pi: ExtensionAPI): void { registerCacheCommand(pi); }
