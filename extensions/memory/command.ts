import { runOverlay } from "../shared/interaction/overlay.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { layoutError, loadNativeLayout } from "../shared/scroll-panel/native-layout.ts";
import type { NativeLayout } from "../shared/scroll-panel/native-layout.ts";
import { readEnabled, setEnabled } from "./config.ts";
import { PublishedError } from "./paths.ts";
import { MemoryError, fail } from "./policy.ts";
import { MemoryPanel } from "./panel.ts";
import type { DetailResult, PanelAction, PanelSnapshot } from "./panel.ts";
import { commandDiagnostic, displayText, readTopicPreview } from "./preview.ts";
import type { MemoryStore } from "./store.ts";

export interface CommandOrigin { agentDir: string; store?: MemoryStore; diagnostic?: string; assertActive: () => void }
export interface MemoryCommandOptions {
  /** Native bounded layout provider; injectable so tests never depend on host internals. */
  loadLayout?: () => Promise<NativeLayout>;
}

const HELP = "Memory: /memory opens the read-only topic browser in TUI; /memory tree [prefix], /memory search <query>, /memory compact [topic], /memory reconcile, /memory on, /memory off, /memory help. Disabled memory remains readable; existing conversation context is not revoked.";

export function registerMemoryCommand(
  pi: ExtensionAPI,
  getOrigin: (cwd: string) => CommandOrigin | Promise<CommandOrigin>,
  options: MemoryCommandOptions = {},
): { close: () => void } {
  const loadLayout = options.loadLayout ?? loadNativeLayout;
  let operation: object | undefined;
  let closePanel: (() => void) | undefined;

  function close(): void {
    operation = undefined;
    const closeOwned = closePanel;
    closePanel = undefined;
    closeOwned?.();
  }

  pi.registerCommand("memory", {
    description: "Browse project memory (read-only); tree, search, compact, reconcile, on, off, help",
    handler: async (args, ctx) => {
      if (operation) { ctx.ui.notify("Memory interaction already open.", "warning"); return; }
      const token = {};
      operation = token;
      const cwd = ctx.cwd;
      let origin: CommandOrigin | undefined;
      const check = () => { if (operation !== token || ctx.cwd !== cwd) fail("closed", "Memory interaction is closed."); origin!.assertActive(); };
      const notify = (message: string, type: "info" | "warning" | "error" = "info") => { check(); ctx.ui.notify(displayText(message), type); check(); };

      try {
        const supplied = getOrigin(ctx.cwd);
        origin = supplied instanceof Promise ? await supplied : supplied;
        check();
        const text = args.trim();
        if (text === "help") { notify(HELP); return; }
        if (text === "on" || text === "off") {
          const notice = await toggle(origin, text === "on", check);
          check();
          notify(notice, "warning");
          return;
        }
        if (text === "tree" || text.startsWith("tree ")) {
          if (!origin.store) { notify(origin.diagnostic ?? "Memory project unavailable.", "error"); return; }
          const prefix = text.slice(4).trim() || undefined;
          const nodes = origin.store.tree({ prefix, includeArchive: false });
          check();
          const summary = nodes.length === 0
            ? "No memory topics found."
            : nodes.map(n => `${n.topic} (${n.entryCount} entries, ${n.charCount}/${n.maxChars ?? 0} chars${n.compactPending ? ", compact-pending" : ""})${n.preview ? ` — ${n.preview}` : ""}`).join("\n");
          notify(summary);
          return;
        }
        if (text === "search" || text.startsWith("search ")) {
          if (!origin.store) { notify(origin.diagnostic ?? "Memory project unavailable.", "error"); return; }
          const query = text.slice(6).trim();
          if (!query) { notify("Usage: /memory search <query>", "warning"); return; }
          const hits = origin.store.search(query, { includeArchive: true, limit: 20 });
          check();
          const summary = hits.length === 0
            ? `No memories matched "${query}".`
            : hits.map(h => `${h.path}:${h.line}${h.entryId ? ` [${h.entryId}]` : ""} — ${h.snippet}`).join("\n");
          notify(summary);
          return;
        }
        if (text === "compact" || text.startsWith("compact ")) {
          if (!origin.store) { notify(origin.diagnostic ?? "Memory project unavailable.", "error"); return; }
          const topic = text.slice(7).trim() || undefined;
          const results = await origin.store.compact(topic, {}, check);
          check();
          const summary = results.length === 0
            ? "No memory topics to compact."
            : results.map(r => `${r.topic}: ${r.beforeEntries}→${r.afterEntries} entries (${r.beforeChars}→${r.afterChars} chars${r.archivedEntries > 0 ? `, archived ${r.archivedEntries}` : ""})`).join("\n");
          notify(`Memory compact complete:\n${summary}`);
          return;
        }
        if (text === "reconcile") {
          if (!origin.store) { notify(origin.diagnostic ?? "Memory project unavailable.", "error"); return; }
          const res = await origin.store.reconcile(check);
          check();
          notify(`Memory index reconciled across ${res.totalTopics} topics (recovered ${res.recoveredCount} entries into MEMORY.md).`);
          return;
        }
        if (text) { notify(HELP, "warning"); return; }

        if (ctx.mode !== "tui") {
          const snapshot = loadSnapshot(origin, false, check);
          const totalEntries = snapshot.nodes.reduce((sum, n) => sum + n.entryCount, 0);
          notify(`Memory · ${snapshot.project} · ${snapshot.enabled === undefined ? "Unknown" : snapshot.enabled ? "Enabled" : "Disabled"} · ${snapshot.nodes.length} topics · ${totalEntries} entries\n${snapshot.diagnostic ?? ""}\n${HELP}`);
          return;
        }

        let layout: NativeLayout;
        try { layout = await loadLayout(); } catch (error) { check(); notify(layoutError(error, "Memory").message, "error"); return; }
        check();

        const owner = origin;
        const snapshot = loadSnapshot(owner, false, check);
        let panel: MemoryPanel | undefined;
        let ended = false;
        let detailSeq = 0;
        let refreshSeq = 0;
        const controller = new AbortController();
        const closeInteraction = () => controller.abort();
        const current = () => { try { check(); return true; } catch { return false; } };
        let interactionSignal: AbortSignal | undefined;
        const live = () => !ended && !controller.signal.aborted && !interactionSignal?.aborted && current();
        const later = (task: () => void) => { void Promise.resolve().then(() => { if (live()) task(); }).catch(() => {}); };

        const onAction = (action: PanelAction) => {
          if (action.kind === "close") { cancelPanel?.(); return; }
          if (!live()) return;
          if (action.kind === "back") { detailSeq++; return; }
          if (action.kind === "detail") {
            const seq = ++detailSeq;
            later(() => {
              const result = loadDetail(owner, action.topic);
              if (seq === detailSeq && live()) panel?.showDetail(result);
            });
            return;
          }
          const seq = ++refreshSeq;
          const detailTopic = action.detail;
          later(() => {
            const next = loadSnapshot(owner, action.includeArchive, check);
            const result = detailTopic ? loadDetail(owner, detailTopic) : undefined;
            if (seq === refreshSeq && live()) panel?.update(next, result, "Reloaded from disk (read-only).");
          });
        };

        let cancelPanel: (() => void) | undefined;
        if (operation === token) closePanel = closeInteraction;
        const result = await runOverlay<void>(ctx, {
          signal: controller.signal,
          isCurrent: current,
          overlayOptions: { width: "100%", maxHeight: "100%", anchor: "top-left", margin: 0 },
          create(tui, theme, _keys, interaction) {
            interactionSignal = interaction.signal;
            cancelPanel = interaction.cancel;
            panel = new MemoryPanel({
              snapshot,
              theme,
              tui,
              layout,
              onAction,
              unavailable: error => { if (live()) { try { ctx.ui.notify(error.message, "error"); } catch { /* host may be closing */ } } },
            });
            return panel;
          },
        });
        ended = true;
        if (result.kind === "error") throw result.error;
        if (operation === token) closePanel = undefined;
      } catch (error) {
        if (operation === token) {
          try {
            if (ctx.cwd !== cwd) return;
            origin?.assertActive();
            ctx.ui.notify(commandDiagnostic(error), "error");
          } catch { /* Retired callbacks cannot publish to another session. */ }
        }
      } finally {
        if (operation === token) { operation = undefined; closePanel = undefined; }
      }
    },
  });

  return { close };
}

/** Read-only topic tree snapshot; never mutates disk. */
export function loadSnapshot(origin: CommandOrigin, includeArchive: boolean, check: () => void): PanelSnapshot {
  check();
  const snapshot: PanelSnapshot = { project: origin.store?.project.name ?? "Current project", nodes: [], includeArchive };
  try { snapshot.enabled = readEnabled(origin.agentDir); } catch (error) { snapshot.diagnostic = commandDiagnostic(error); }
  if (!origin.store) { snapshot.diagnostic = origin.diagnostic ?? "Memory project unavailable."; return snapshot; }
  try { snapshot.nodes = origin.store.tree({ includeArchive }); }
  catch (error) { snapshot.diagnostic = commandDiagnostic(error); }
  check();
  return snapshot;
}

/** Bounded topic detail read; distinguishes missing topics from corrupt/unreadable data. */
export function loadDetail(origin: CommandOrigin, topic: string): DetailResult {
  if (!origin.store) return { topic, error: origin.diagnostic ?? "Memory project unavailable." };
  try { return { topic, detail: readTopicPreview(origin.store, topic) }; }
  catch (error) {
    const missing = (error instanceof MemoryError && error.code === "missing") ||
      (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT");
    return { topic, error: commandDiagnostic(error), ...(missing ? { missing: true } : {}) };
  }
}

async function toggle(origin: CommandOrigin, enabled: boolean, check: () => void): Promise<string> {
  check();
  try { await setEnabled(origin.agentDir, enabled, check); check(); }
  catch (error) {
    check();
    if (!(error instanceof PublishedError)) throw error;
    const actual = readEnabled(origin.agentDir);
    check();
    return `Memory is ${actual ? "Enabled" : "Disabled"} on disk, but durability confirmation failed. Existing conversation context is not revoked.`;
  }
  return `Memory ${enabled ? "Enabled" : "Disabled"}. Existing conversation context is not revoked.`;
}
