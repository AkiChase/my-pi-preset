import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { expandHint, textPreview } from "../../beautify/card-primitives.ts";
import { clean, clip, wrap } from "../../beautify/layout.ts";
import { createToolCardRenderers, type ToolCardDescription } from "../../beautify/tool-card.ts";
import { component } from "../../beautify/tools/shared.ts";
import { text, type Args, type RenderContext } from "../../beautify/types.ts";

type HostResult = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];

export interface TrellisDispatchDetails {
  action?: "dispatch" | "stop";
  agentId?: string;
  agentIds?: readonly string[];
  mode?: "source";
  cwd?: string;
  role?: string;
  task?: string;
  model?: string;
  unidentified?: number;
}

function argText(value: unknown, omitSentinels = true): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = clean(value).trim();
  if (!trimmed) return undefined;
  if (omitSentinels && (trimmed === "null" || trimmed === "default")) return undefined;
  return trimmed;
}

function rawPrompt(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = clean(value);
  const trimmed = cleaned.trim();
  if (!trimmed || trimmed === "null") return undefined;
  return cleaned;
}

function parseDispatchDetails(raw: unknown): { ok: true; value: TrellisDispatchDetails | undefined } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false };
  const record = raw as Record<string, unknown>;
  const details: TrellisDispatchDetails = {};

  if (record.action !== undefined) {
    if (record.action !== "dispatch" && record.action !== "stop") return { ok: false };
    details.action = record.action;
  }
  if (record.agentId !== undefined) {
    if (typeof record.agentId !== "string" || !record.agentId.trim()) return { ok: false };
    details.agentId = record.agentId;
  }
  if (record.agentIds !== undefined) {
    if (!Array.isArray(record.agentIds) || record.agentIds.some(item => typeof item !== "string" || !item.trim())) return { ok: false };
    details.agentIds = record.agentIds as string[];
  }
  if (record.mode !== undefined) {
    if (record.mode !== "source") return { ok: false };
    details.mode = record.mode;
  }
  if (record.cwd !== undefined) {
    if (typeof record.cwd !== "string") return { ok: false };
    details.cwd = record.cwd;
  }
  if (record.role !== undefined) {
    if (typeof record.role !== "string") return { ok: false };
    details.role = record.role;
  }
  if (record.task !== undefined) {
    if (typeof record.task !== "string") return { ok: false };
    details.task = record.task;
  }
  if (record.model !== undefined) {
    if (typeof record.model !== "string") return { ok: false };
    details.model = record.model;
  }
  if (record.unidentified !== undefined) {
    if (typeof record.unidentified !== "number" || !Number.isInteger(record.unidentified) || record.unidentified < 0) return { ok: false };
    details.unidentified = record.unidentified;
  }
  return { ok: true, value: details };
}

function summarizeDispatch(args: Args, details: TrellisDispatchDetails | undefined): string {
  const action = details?.action ?? argText(args.action, false);
  const task = details?.task ? clean(details.task).trim() : argText(args.task);
  if (action === "stop") {
    return ["stop", task].filter(Boolean).join(" · ");
  }
  const role = details?.role ? clean(details.role).trim() : argText(args.agent);
  const model = details?.model ? clean(details.model).trim() : argText(args.model);
  if (action === "dispatch" || role) {
    return [role, task, model].filter(Boolean).join(" · ");
  }
  return [action, task].filter(Boolean).join(" · ");
}

function compactRows(rows: readonly string[], width: number, theme: Theme): string[] {
  if (rows.length <= 3) return [...rows];
  const hint = clip(`… (${rows.length - 2} more lines, ${expandHint()})`, width, "");
  return hint ? [...rows.slice(0, 2), theme.fg("muted", hint)] : rows.slice(0, 3);
}

function fallbackTextBody(raw: string, width: number, theme: Theme, expanded: boolean, isError: boolean): string[] {
  if (!raw) return [];
  const preview = textPreview(raw, width, { expanded });
  const tone = isError ? "error" : "toolOutput";
  const rows = preview.rows.map(row => theme.fg(tone, row));
  if (preview.hidden) {
    const hint = clip(`… (${preview.omittedRows} more lines, ${expandHint()})`, width, "");
    if (hint) rows.push(theme.fg("muted", hint));
  }
  return rows;
}

function metadataLines(args: Args, details: TrellisDispatchDetails | undefined): string[] {
  const lines: string[] = [];
  const action = details?.action ?? argText(args.action, false);
  const role = details?.role ? clean(details.role).trim() : argText(args.agent);
  const task = details?.task ? clean(details.task).trim() : argText(args.task);
  const model = details?.model ? clean(details.model).trim() : argText(args.model);
  const cwd = details?.cwd ? clean(details.cwd).trim() : undefined;
  if (action === "stop") {
    lines.push("Action: stop");
  } else if (role) {
    lines.push(`Role: ${role}`);
  }
  if (task) lines.push(`Task: ${task}`);
  if (model) lines.push(`Model: ${model}`);
  if (cwd) lines.push(`Directory: ${cwd}`);
  return lines;
}

function renderPendingExpandedBody(args: Args, theme: Theme): Component | undefined {
  const meta = metadataLines(args, undefined);
  const prompt = rawPrompt(args.prompt);
  if (!meta.length && !prompt) return undefined;
  return component(width => {
    const rows: string[] = [];
    for (const line of meta) {
      rows.push(...wrap(line, width).map(row => theme.fg("muted", row)));
    }
    if (prompt) {
      rows.push(...wrap(`Prompt: ${prompt}`, width).map(row => theme.fg("toolOutput", row)));
    }
    return rows;
  });
}

function renderDispatchResultBody(
  args: Args,
  result: HostResult,
  context: RenderContext,
  theme: Theme,
  parsed: ReturnType<typeof parseDispatchDetails>,
): Component {
  const resultText = text(result);
  if (!parsed.ok) {
    return component(width => fallbackTextBody(resultText, width, theme, context.expanded, context.isError));
  }
  const details = parsed.value;

  if (context.isError) {
    const reason = clean(resultText).split("\n").find(line => line.trim())?.trim() || "unknown";
    return component(width => {
      if (!context.expanded) {
        return [theme.fg("error", clip(`Error: ${reason}`, width, ""))].filter(Boolean);
      }
      const rows: string[] = [];
      for (const line of metadataLines(args, details)) {
        rows.push(...wrap(line, width).map(row => theme.fg("muted", row)));
      }
      rows.push(...wrap(resultText || `Error: ${reason}`, width).map(row => theme.fg("error", row)));
      return rows;
    });
  }

  if (details?.agentId && details.action !== "stop") {
    const id = clean(details.agentId).trim();
    const targetLine = `  ⎿  Target: running in background (ID: ${id})`;
    return component(width => {
      if (!context.expanded) {
        return compactRows(wrap(targetLine, width).map(row => theme.fg("dim", row)), width, theme);
      }
      const rows: string[] = [
        ...wrap(targetLine, width).map(row => theme.fg("dim", row)),
        ...metadataLines(args, details).flatMap(line => wrap(line, width).map(row => theme.fg("muted", row))),
      ];
      if (resultText) {
        rows.push(...wrap(resultText, width).map(row => theme.fg("toolOutput", row)));
      }
      const prompt = rawPrompt(args.prompt);
      if (prompt) {
        rows.push(...wrap(`Prompt: ${prompt}`, width).map(row => theme.fg("muted", row)));
      }
      return rows;
    });
  }

  if (details?.agentIds && details.action !== "dispatch") {
    const ids = details.agentIds.map(id => clean(id).trim()).join(", ");
    const extra = details.unidentified ? ` (+${details.unidentified} unidentified)` : "";
    const targetLine = `  ⎿  Target: stop requested (${ids})${extra}`;
    return component(width => {
      if (!context.expanded) {
        return compactRows(wrap(targetLine, width).map(row => theme.fg("dim", row)), width, theme);
      }
      const rows: string[] = [
        ...wrap(targetLine, width).map(row => theme.fg("dim", row)),
        ...metadataLines(args, details).flatMap(line => wrap(line, width).map(row => theme.fg("muted", row))),
      ];
      if (resultText) {
        rows.push(...wrap(resultText, width).map(row => theme.fg("toolOutput", row)));
      }
      return rows;
    });
  }

  return component(width => fallbackTextBody(resultText, width, theme, context.expanded, context.isError));
}

function describeDispatchCard(
  args: Args,
  result: HostResult | undefined,
  context: RenderContext,
  theme: Theme,
): ToolCardDescription {
  const parsed = result ? parseDispatchDetails(result.details) : { ok: true as const, value: undefined };
  const details = parsed.ok ? parsed.value : undefined;
  const summary = summarizeDispatch(args, details);

  if (!result) {
    const body = context.expanded ? renderPendingExpandedBody(args, theme) : undefined;
    return {
      identity: "trellis_dispatch",
      summary,
      ...(body ? { body } : {}),
    };
  }

  return {
    identity: "trellis_dispatch",
    summary,
    body: renderDispatchResultBody(args, result, context, theme, parsed),
  };
}

/** Cooperative tool-card renderer for `trellis_dispatch`, aligned with `subagent_run`. */
export function createDispatchCardRenderers(): ToolRenderers {
  return createToolCardRenderers("trellis_dispatch", undefined, describeDispatchCard);
}
