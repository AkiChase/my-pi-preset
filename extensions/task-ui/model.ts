import type { Theme } from "@earendil-works/pi-coding-agent";
import type { TaskView } from "./types.ts";

export const FINISHED_LINGER_MS = 4_000;
export const isTerminal = (view: TaskView): boolean => ["completed", "failed", "stopped", "interrupted"].includes(view.status);
export interface TaskRow {
    readonly view: TaskView; readonly depth: number; readonly group: boolean;
    readonly prefix?: string; readonly descendantCount?: number;
}

/** Pure parent-key tree projection shared by the panel and compact overview. */
export function taskTreeRows(views: readonly TaskView[], collapsed: ReadonlySet<string> = new Set()): TaskRow[] {
    const byKey = new Map(views.map(view => [view.key, view]));
    const children = new Map<string, TaskView[]>();
    for (const view of views) if (view.parentKey && byKey.has(view.parentKey)) {
        const group = children.get(view.parentKey) ?? []; group.push(view); children.set(view.parentKey, group);
    }
    const descendants = (key: string, visited = new Set<string>([key])): number => {
        let count = 0;
        for (const child of children.get(key) ?? []) if (!visited.has(child.key)) {
            visited.add(child.key); count++; count += descendants(child.key, visited);
        }
        return count;
    };
    const rows: TaskRow[] = [], seen = new Set<string>();
    const visit = (view: TaskView, depth: number, continuation: boolean[] = [], last = true) => {
        if (seen.has(view.key)) return;
        seen.add(view.key);
        const nested = children.get(view.key) ?? [];
        const prefix = depth ? continuation.map(more => more ? "│  " : "   ").join("") + (last ? "└─" : "├─") : "";
        rows.push({ view, depth, group: nested.length > 0 || view.kind === "workflow", prefix, descendantCount: descendants(view.key) });
        if (!collapsed.has(view.key)) nested.forEach((child, index) => visit(child, depth + 1, depth ? [...continuation, !last] : [], index === nested.length - 1));
    };
    for (const view of views) if (!view.parentKey || !byKey.has(view.parentKey)) visit(view, 0);
    // Cyclic/invalid external hierarchy must not silently hide every row.
    for (const view of views) if (!seen.has(view.key) && (!view.parentKey || !collapsed.has(view.parentKey))) {
        let parent = view.parentKey; const ancestors = new Set<string>(); let cycle = false, hidden = false;
        while (parent && byKey.has(parent)) {
            if (collapsed.has(parent) && seen.has(parent)) { hidden = true; break; }
            if (ancestors.has(parent)) { cycle = true; break; }
            ancestors.add(parent); parent = byKey.get(parent)?.parentKey;
        }
        if (cycle && !hidden) visit(view, 0);
    }
    return rows;
}

/** Interaction-only metadata. Never retains backend records or consumes results. */
export class TaskPanelModel {
    private readonly collapsed = new Set<string>();
    private readonly retained = new Map<string, TaskView>();
    private current: readonly TaskView[] = [];
    selected: TaskView | undefined;
    private readonly options: { retainTerminal?: boolean };
    constructor(options: { retainTerminal?: boolean } = {}) { this.options = options; }
    /** Includes collapsed descendants and the pinned final selection for cross-page dedup. */
    get retainedViews(): readonly TaskView[] {
        return this.selected && !this.current.some(view => view.key === this.selected?.key) ? [...this.current, this.selected] : this.current;
    }

    refresh(views: readonly TaskView[], now = Date.now()): TaskRow[] {
        if (this.options.retainTerminal) {
            this.retained.clear();
            if (this.selected && !views.some(view => view.key === this.selected?.key)) this.selected = undefined;
        }
        for (const view of views) this.retained.set(view.key, view);
        // Keep a completed group together even when backend metadata sweep starts.
        const all = [...this.retained.values()];
        const byKey = new Map(all.map(view => [view.key, view]));
        const rootOf = (view: TaskView): TaskView => {
            const seen = new Set([view.key]);
            let root = view;
            while (root.parentKey && byKey.has(root.parentKey) && !seen.has(root.parentKey)) {
                seen.add(root.parentKey); root = byKey.get(root.parentKey)!;
            }
            return root;
        };
        const liveKeys = new Set(views.map(view => view.key));
        this.current = all.filter(view => {
            const root = rootOf(view);
            const keep = this.options.retainTerminal || (!isTerminal(root) ? liveKeys.has(root.key) : root.endedAt !== undefined && now - root.endedAt < FINISHED_LINGER_MS);
            if (!keep) this.retained.delete(view.key);
            return keep;
        });
        const liveSelected = views.find(view => view.key === this.selected?.key);
        if (liveSelected) this.selected = liveSelected;
        // A source can reparent the selected identity beneath an already collapsed
        // row. Reconcile before the final pin can turn that hidden child into a root.
        const currentByKey = new Map(this.current.map(view => [view.key, view]));
        let parent = this.selected?.parentKey;
        const ancestors = new Set<string>(this.selected ? [this.selected.key] : []);
        while (parent && !ancestors.has(parent)) {
            ancestors.add(parent);
            const ancestor = currentByKey.get(parent);
            if (!ancestor) break;
            if (this.collapsed.has(parent)) this.selected = ancestor;
            parent = ancestor.parentKey;
        }
        const rows = this.rows();
        if (!this.selected && rows[0]) this.selected = rows[0].view;
        // The one pinned final snapshot outlives display retention, until switching.
        if (this.selected && !rows.some(row => row.view.key === this.selected?.key)) rows.push({ view: this.selected, depth: 0, group: false });
        return rows;
    }

    private rows(): TaskRow[] { return taskTreeRows(this.current, this.collapsed); }
    select(view: TaskView): void { this.selected = view; }
    expand(key: string): void { this.collapsed.delete(key); }
    collapse(key: string): void {
        // Move selection before hiding descendants: the final pin must not resurrect a hidden child.
        const byKey = new Map(this.current.map(view => [view.key, view]));
        let parent = this.selected?.parentKey;
        const seen = new Set<string>();
        while (parent && !seen.has(parent)) {
            if (parent === key) { this.selected = byKey.get(key) ?? this.selected; break; }
            seen.add(parent); parent = byKey.get(parent)?.parentKey;
        }
        this.collapsed.add(key);
    }
    isCollapsed(key: string): boolean { return this.collapsed.has(key); }
    dispose(): void { this.selected = undefined; this.retained.clear(); this.collapsed.clear(); this.current = []; }
}

/** Counts independent work, not workflow/ordinary-agent descendants twice. */
export function taskSummary(views: readonly TaskView[], theme?: Pick<Theme, "fg">): string | undefined {
    const paint: Theme["fg"] = (color, text) => theme ? theme.fg(color, text) : text;
    const counts = new Map<string, { active: number; queued: number }>();
    for (const view of views) {
        if (view.parentKey || isTerminal(view)) continue;
        const count = counts.get(view.kind) ?? { active: 0, queued: 0 };
        if (view.status === "queued" || view.status === "starting") count.queued++; else count.active++;
        counts.set(view.kind, count);
    }
    return counts.size ? ["shell", "monitor", "agent", "workflow"].flatMap(kind => {
        const count = counts.get(kind);
        return count ? [`${paint("accent", kind)}${paint("dim", ":")} ${paint("text", String(count.active))} ${paint("success", "active")}${count.queued ? `${paint("dim", " / ")}${paint("text", String(count.queued))} ${paint("warning", "queued")}` : ""}`] : [];
    }).join(paint("dim", " · ")) : undefined;
}
