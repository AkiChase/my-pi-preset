import type { AutocompleteItem, AutocompleteProvider } from "@earendil-works/pi-tui";
import { atDirectory, atPrefix, isRemovedTriggerValid, type RemovedTrigger } from "./token.ts";
import type { FocusScreen, PathEditor } from "./compat.ts";

export interface Lease {
  editor?: PathEditor;
  screen?: FocusScreen;
  generation: number;
  queryRevision: number;
  depth: number;
  tabGeneration?: number;
  paste: boolean;
  scheduled: boolean;
  queries: number;
  removedTrigger?: RemovedTrigger;
  request?: () => void;
  provider?: AutocompleteProvider;
  providerOwner?: PathEditor['setAutocompleteProvider'];
  cancelRequest?: () => void;
  pending?: object;
  release(): void;
}
export interface Cell { lease?: Lease; closed: boolean; revision: number; queryAllowed: boolean; fail(): void }
export function ready(cell: Cell, lease: Lease): lease is Lease & { editor: PathEditor; screen: FocusScreen } {
  return !cell.closed && cell.lease === lease && !!lease.editor && !!lease.screen && lease.editor.focused &&
    lease.screen.getFocusedComponent() === lease.editor && !lease.screen.hasOverlay();
}
interface CompletionOutcome {
  lines: string[];
  cursorLine: number;
  cursorCol: number;
  removedTrigger?: RemovedTrigger;
}
// Mirrors Pi 1.11's Editor.insertCompletion trigger removal without reading private editor state.
function mapCompletionOutcome(
  viewLines: string[],
  cursorLine: number,
  viewCol: number,
  shown: RemovedTrigger | undefined,
  item: AutocompleteItem,
  prefix: string,
  result: { lines: string[]; cursorLine: number; cursorCol: number },
): CompletionOutcome {
  let start = viewCol - prefix.length;
  let line = result.lines[cursorLine] ?? '';
  let cursorCol = result.cursorCol;
  if (result.cursorLine !== cursorLine || start < 0 || !line.startsWith((viewLines[cursorLine] ?? '').slice(0, start))) {
    return { lines: result.lines, cursorLine: result.cursorLine, cursorCol: result.cursorCol };
  }
  if (shown && shown.col < start) {
    line = line.slice(0, shown.col) + line.slice(shown.col + shown.trigger.length);
    start -= shown.trigger.length;
    cursorCol -= shown.trigger.length;
  }
  let removedTrigger: RemovedTrigger | undefined;
  const trigger = item.trigger;
  if (trigger && item.value.startsWith(trigger) && line.startsWith(trigger, start) && cursorCol >= start + trigger.length) {
    line = line.slice(0, start) + line.slice(start + trigger.length);
    cursorCol -= trigger.length;
    removedTrigger = {
      trigger,
      line: cursorLine,
      col: start,
      before: line.slice(0, start),
      inserted: line.slice(start, Math.min(cursorCol, start + item.value.length - trigger.length)),
    };
  }
  const lines = [...result.lines];
  lines[cursorLine] = line;
  return { lines, cursorLine: result.cursorLine, cursorCol, removedTrigger };
}
function scheduleSuggestions(
  cell: Cell,
  lease: Lease,
  raw: { lines: string[]; cursorLine: number; cursorCol: number },
  mapped: CompletionOutcome,
): void {
  const pending = {}; lease.pending = pending;
  const generation = lease.generation;
  const rawText = raw.lines.join('\n'), mappedText = mapped.lines.join('\n');
  queueMicrotask(() => {
    if (lease.pending !== pending) return;
    lease.pending = undefined;
    if (!ready(cell, lease) || lease.generation !== generation) return;
    if (lease.editor.isShowingAutocomplete()) return;
    const actualText = lease.editor.getText(), cursor = lease.editor.getCursor();
    const matchedMapped = actualText === mappedText && cursor.line === mapped.cursorLine && cursor.col === mapped.cursorCol;
    const matchedRaw = actualText === rawText && cursor.line === raw.cursorLine && cursor.col === raw.cursorCol;
    if (!matchedMapped && !matchedRaw) return;
    if (!matchedMapped && matchedRaw) lease.removedTrigger = undefined;
    lease.request?.();
  });
}
export function wrapProvider(cell: Cell, current: AutocompleteProvider): AutocompleteProvider {
  const tickets = new WeakMap<AutocompleteItem, { lease: Lease; generation: number; text: string; line: number; col: number }>();
  return {
    ...(current.triggerCharacters ? { triggerCharacters: current.triggerCharacters } : {}),
    ...(current.shouldTriggerFileCompletion ? { shouldTriggerFileCompletion: (lines, line, col) => current.shouldTriggerFileCompletion!.call(current, lines, line, col) } : {}),
    async getSuggestions(lines, line, col, options) {
      const lease = cell.lease;
      // Scope additional cancellation to attachment queries, not slash commands,
      // agent-independent triggers or arbitrary native Tab providers.
      const owned = lease && atPrefix(lines[line] ?? '', col) !== undefined;
      const generation = lease?.generation, queryRevision = lease?.queryRevision, allowed = cell.queryAllowed;
      const text = owned ? lines.join('\n') : undefined;
      if (owned && (!ready(cell, lease) || !allowed)) { lease.scheduled = false; return null; }
      if (owned) { lease.scheduled = false; lease.queries++; }
      let result;
      try { result = await current.getSuggestions.call(current, lines, line, col, options); }
      finally { if (owned && lease) lease.queries--; }
      // The SDK handles snapshots/abort; the owner adds Escape, mouse, focus and retirement
      // invalidation, including CustomEditor's no-list Escape handler while a request awaits.
      if (owned && (!allowed || !cell.queryAllowed || !ready(cell, lease) || queryRevision !== lease.queryRevision)) return null;
      if (result && owned && lease) for (const item of result.items) tickets.set(item, { lease, generation: generation!, text: text!, line, col });
      return result;
    },
    applyCompletion(lines, line, col, item, prefix) {
      const lease = cell.lease, ticket = tickets.get(item);
      const shown = lease && ready(cell, lease) && lease.removedTrigger &&
        isRemovedTriggerValid(lease.removedTrigger, lease.editor.getLines(), lease.editor.getCursor().line, lease.editor.getCursor().col)
        ? lease.removedTrigger : undefined;
      // Native lists remain selectable while a newer query awaits. Reject before
      // delegation: applying an old prefix length to new text duplicates path segments.
      if (lease && ready(cell, lease) && !lease.paste && prefix.startsWith('@') && ticket?.lease === lease &&
        (atPrefix(lines[line] ?? '', col) !== prefix || ticket.text !== lines.join('\n') || ticket.line !== line || ticket.col !== col)) {
        const unchanged = { lines, cursorLine: line, cursorCol: col };
        const mapped = mapCompletionOutcome(lines, line, col, shown, item, prefix, unchanged);
        lease.removedTrigger = mapped.removedTrigger;
        scheduleSuggestions(cell, lease, unchanged, mapped);
        return unchanged;
      }
      const result = current.applyCompletion.call(current, lines, line, col, item, prefix);
      const mapped = mapCompletionOutcome(lines, line, col, shown, item, prefix, result);
      if (lease) lease.removedTrigger = mapped.removedTrigger;
      if (!lease || !ready(cell, lease) || lease.paste || !prefix.startsWith('@') || atPrefix(lines[line] ?? '', col) !== prefix ||
        !item.label.endsWith('/') || !item.value.replace(/"$/, '').endsWith('/') ||
        !atDirectory(result.lines, result.cursorLine, result.cursorCol)) return result;
      // List acceptance runs in handleInput/handleMouse; force-Tab's single-item branch
      // applies asynchronously. A later real input must invalidate that latter intent.
      if (!lease.depth && (lease.tabGeneration !== lease.generation || ticket?.lease !== lease || ticket.generation !== lease.generation)) return result;
      scheduleSuggestions(cell, lease, result, mapped);
      return result;
    },
  };
}
