/** usage.ts — Token usage: shapes, accumulator operators, session-stats readers. */

/**
 * Lifetime usage components, accumulated via `message_end` events. Survives
 * compaction (which replaces session.state.messages and would reset any
 * stats-derived sum). cacheRead is excluded because each turn's cacheRead is
 * the cumulative cached prefix re-read on that one call — summing across
 * turns counts the prefix N times. See issue #38.
 *
 * That exclusion is about this *display* total, not about what was billed: the
 * prefix really is re-read and re-charged on every call. So `cacheRead` is
 * accumulated here anyway, kept out of `getLifetimeTotal` and used only where
 * billing is the question — reporting to the parent session, whose own messages
 * pi counts the same way (`addUsageToTotals`). Reporting 0 there would make a
 * subagent's rows count differently from every other row in one total.
 *
 * `cost` is a plain sum for the same reason: it is what pi charged for that one
 * message (`usage.cost.total`, priced from the model's rates), not a cumulative
 * figure. Both are optional because a model with no pricing data reports no
 * cost, and because every accumulator predates them; absent reads as 0.
 */
export type LifetimeUsage = { input: number; output: number; cacheWrite: number; cacheRead?: number; cost?: number };

/**
 * Sum of lifetime *token* components for DISPLAY, or 0 if undefined.
 * Deliberately excludes `cacheRead` (see above) and `cost` — that is money, not
 * tokens, and lives on the same object only because it accumulates on the same
 * events.
 */
export function getLifetimeTotal(u?: LifetimeUsage): number {
  return u ? u.input + u.output + u.cacheWrite : 0;
}

/** Accumulated cost in USD, or 0 when unpriced/undefined. */
export function getLifetimeCost(u?: LifetimeUsage): number {
  return u?.cost ?? 0;
}

/** Add a usage delta into a target accumulator (mutates target). */
export function addUsage(into: LifetimeUsage, delta: LifetimeUsage): void {
  into.input += delta.input;
  into.output += delta.output;
  into.cacheWrite += delta.cacheWrite;
  if (delta.cacheRead) into.cacheRead = (into.cacheRead ?? 0) + delta.cacheRead;
  if (delta.cost) into.cost = (into.cost ?? 0) + delta.cost;
}

/**
 * A pi `Usage`. Rebuilt here rather than imported so this module stays
 * dependency-free for tests; the fields are pi's, and every one of them must be
 * present: pi's `addUsageToTotals` dereferences `usage.cost.total` with no
 * guard, so a partial object throws inside pi rather than at the call site.
 *
 * This is pi's convention for spend in anything handed to a consumer — every
 * extension-facing payload that carries it takes the whole object
 * (`ToolResultEvent`, `ToolResultEventResult`, `AssistantMessage`, …), never a
 * flattened cost. Pi flattens only in computed read APIs it expects you to
 * render, like `SessionStats`. So both places we hand usage to someone else —
 * `AgentToolResult.usage` and the `subagents:completed` / `subagents:failed`
 * events — carry this, and gain whatever pi adds to `Usage` for free.
 */
export type ReportedUsage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
};

/**
 * Render an accumulator as a pi `Usage`, or undefined when nothing was spent —
 * callers attach nothing rather than a zero, so a consumer can tell "spent
 * nothing" from "never ran".
 *
 * `cacheRead` IS included, unlike in `getLifetimeTotal`: pi sums it across a
 * session's own assistant messages, and the prefix genuinely is re-read and
 * re-billed on every call. Only `total` is populated on the cost breakdown; pi
 * reads nothing else from it, and the per-kind split is not tracked.
 */
export function toReportedUsage(u: LifetimeUsage): ReportedUsage | undefined {
  const { input, output, cacheWrite, cacheRead = 0, cost = 0 } = u;
  if (input === 0 && output === 0 && cacheWrite === 0 && cacheRead === 0 && cost === 0) return undefined;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
  };
}

/**
 * Per-message model attribution and raw pi `Usage` carried alongside a
 * `LifetimeUsage` delta from `message_end`, so parent-session accounting via
 * `pi.appendUsage()` retains the real provider, model, and per-kind cost split.
 */
export interface AssistantUsageMeta {
  readonly provider?: string;
  readonly model?: string;
  readonly usage?: ReportedUsage;
}

/** Shape accepted by `pi.appendUsage()`. */
export interface SubagentUsageRecord {
  readonly kind: "subagent";
  readonly provider: string;
  readonly model: string;
  readonly usage: ReportedUsage;
  readonly note?: string;
}

function splitModelFallback(raw?: string): { provider?: string; model?: string } {
  const trimmed = raw?.trim();
  if (!trimmed) return {};
  const slash = trimmed.indexOf("/");
  if (slash > 0 && slash < trimmed.length - 1) {
    return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) };
  }
  return { model: trimmed };
}

function normalizeReportedUsage(raw: ReportedUsage): ReportedUsage | undefined {
  const input = Number.isFinite(raw.input) ? raw.input : 0;
  const output = Number.isFinite(raw.output) ? raw.output : 0;
  const cacheRead = Number.isFinite(raw.cacheRead) ? raw.cacheRead : 0;
  const cacheWrite = Number.isFinite(raw.cacheWrite) ? raw.cacheWrite : 0;
  const costInput = Number.isFinite(raw.cost?.input) ? raw.cost.input : 0;
  const costOutput = Number.isFinite(raw.cost?.output) ? raw.cost.output : 0;
  const costCacheRead = Number.isFinite(raw.cost?.cacheRead) ? raw.cost.cacheRead : 0;
  const costCacheWrite = Number.isFinite(raw.cost?.cacheWrite) ? raw.cost.cacheWrite : 0;
  const costTotal = Number.isFinite(raw.cost?.total) ? raw.cost.total : 0;
  if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0 && costTotal === 0) return undefined;
  const totalTokens = Number.isFinite(raw.totalTokens) && raw.totalTokens > 0
    ? raw.totalTokens
    : input + output + cacheRead + cacheWrite;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens,
    cost: {
      input: costInput,
      output: costOutput,
      cacheRead: costCacheRead,
      cacheWrite: costCacheWrite,
      total: costTotal,
    },
  };
}

/**
 * Build a `pi.appendUsage()` record from one subagent assistant message.
 * Returns `undefined` when nothing was spent (all token and cost fields are 0).
 */
export function buildUsageRecord(
  u: LifetimeUsage,
  meta?: AssistantUsageMeta,
  fallback?: { provider?: string; model?: string; note?: string },
): SubagentUsageRecord | undefined {
  const usage = meta?.usage ? normalizeReportedUsage(meta.usage) : toReportedUsage(u);
  if (!usage) return undefined;
  const parsed = splitModelFallback(fallback?.model);
  const provider = meta?.provider?.trim() || fallback?.provider?.trim() || parsed.provider || "unknown";
  const model = meta?.model?.trim() || parsed.model || "unknown";
  const note = fallback?.note?.trim() || undefined;
  return note
    ? { kind: "subagent", provider, model, usage, note }
    : { kind: "subagent", provider, model, usage };
}

/** Minimal shape we read from upstream `getSessionStats()`. */
export type SessionStatsLike = {
  tokens: { input: number; output: number; cacheWrite: number };
  contextUsage?: { percent: number | null };
};
export type SessionLike = { getSessionStats(): SessionStatsLike };

/**
 * Session-scoped token count: input + output + cacheWrite as reported by
 * upstream `getSessionStats().tokens` for the *current* session window.
 *
 * RESETS at compaction — upstream replaces `session.state.messages` and the
 * stats are derived from that array. For a lifetime total that survives
 * compaction, use `getLifetimeTotal(lifetimeUsage)` instead, which reads
 * from an independent accumulator fed by `message_end` events.
 *
 * Avoids upstream's `tokens.total` field, which sums per-turn `cacheRead`
 * and so counts the cumulative cached prefix N times across N turns
 * (issue #38).
 */
export function getSessionTokens(session: SessionLike | undefined): number {
  if (!session) return 0;
  try {
    const t = session.getSessionStats().tokens;
    return t.input + t.output + t.cacheWrite;
  } catch { return 0; }
}

/**
 * Context-window utilization (0–100), or null when unavailable
 * (no model contextWindow, or post-compaction before the next response).
 */
export function getSessionContextPercent(session: SessionLike | undefined): number | null {
  if (!session) return null;
  try { return session.getSessionStats().contextUsage?.percent ?? null; }
  catch { return null; }
}
