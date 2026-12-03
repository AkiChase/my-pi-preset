import assert from "node:assert/strict";
import { it } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext, ExtensionUIContext, RegisteredCommand, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import cachePanel from "../../cache-panel.ts";
import { registerCacheCommand, loadCacheSnapshot } from "../index.ts";
import { CachePanel } from "../panel.ts";
import { fakeLayout, fakeTui, testTheme } from "../../memory/__tests__/ui-helpers.ts";
import { assistantEntry, keys, snapshotOf } from "./helpers.ts";
import { ENTRY_TYPE } from "../../response-trace/records.ts";
import type { NativeLayout } from "../../shared/scroll-panel/native-layout.ts";

const flush = () => new Promise(resolve => setImmediate(resolve));
type Custom = ExtensionUIContext["custom"];
function harness(options: { loadLayout?: () => Promise<NativeLayout>; entries?: SessionEntry[] } = {}) {
  let entries = options.entries ?? [];
  let handler!: RegisteredCommand["handler"];
  const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
  const pi = { registerCommand(name: string, value: Omit<RegisteredCommand, "name" | "sourceInfo">) { assert.equal(name, "cache"); handler = value.handler; }, on(name: string, fn: (event: unknown, ctx: ExtensionContext) => unknown) { handlers.set(name, fn); } } as unknown as ExtensionAPI;
  const owner = registerCacheCommand(pi, { loadLayout: options.loadLayout ?? (async () => fakeLayout()) });
  let scans = 0;
  const notices: string[] = [], violations: string[] = [], scripts: ((panel: CachePanel) => void)[] = [];
  let overlay = false, panels = 0, current: CachePanel | undefined;
  const ui = {
    custom: ((factory: Parameters<Custom>[0], opts: Parameters<Custom>[1]) => {
      if (overlay) violations.push("nested");
      overlay = true; panels++;
      return new Promise(resolve => {
        let installed = false, ended = false;
        const done = () => { if (!installed) violations.push("done before install"); if (ended) { violations.push("done twice"); return; } ended = true; overlay = false; resolve(undefined as never); };
        const component = factory(fakeTui(30, 78) as unknown as TUI, testTheme(), {} as Parameters<typeof factory>[2], done);
        assert.ok(component instanceof CachePanel); current = component; component.render(78);
        queueMicrotask(() => { installed = true; opts?.onHandle?.({} as Parameters<NonNullable<NonNullable<Parameters<Custom>[1]>["onHandle"]>>[0]); if (!ended) (scripts.shift() ?? (panel => panel.handleInput(keys.escape)))(component); });
      });
    }) as Custom,
    notify(text: string) { notices.push(text); },
  } as unknown as ExtensionUIContext;
  const ctx = { mode: "tui", hasUI: true, cwd: "/fixture", ui, sessionManager: { getSessionId() { return "fixture-session"; }, getBranch() { scans++; return entries; }, getLeafId() { return entries.at(-1)?.id ?? null; } } } as unknown as ExtensionCommandContext;
  return { ctx, scripts, notices, violations, owner, run: () => handler("", ctx), emit: (name: string) => handlers.get(name)!({}, ctx as unknown as ExtensionContext), setEntries(next: SessionEntry[]) { entries = next; }, get overlay() { return overlay; }, get scans() { return scans; }, get panels() { return panels; }, get current() { return current; } };
}

it("registers the real entry, joins trace data, and defers r reload outside render/input", async () => {
  const h = harness();
  const entries = [assistantEntry("a"), { type: "custom", id: "t", parentId: null, timestamp: new Date().toISOString(), customType: ENTRY_TYPE, data: { version: 2, targetEntryId: "a", status: 200, attributes: { "x-trace-id": "1234567890abcdef" }, provider: "p", api: "x", model: "m", receivedAt: new Date().toISOString() } } as SessionEntry];
  h.setEntries(entries);
  h.scripts.push(panel => {
    const scans = h.scans; panel.render(78); panel.handleInput(keys.enter); assert.equal(h.scans, scans);
    assert.match(panel.render(78).join("\n"), /x-trace-id  1234567890abcdef/);
    panel.handleInput("r"); assert.equal(h.scans, scans);
    queueMicrotask(() => { panel.handleInput(keys.escape); panel.handleInput(keys.escape); });
  });
  await h.run(); await flush(); assert.equal(h.scans, 2); assert.deepEqual(h.violations, []);
});

it("non-TUI notifies a one-line count/token/anomaly summary without opening layout", async () => {
  let loaded = false;
  const h = harness({ loadLayout: async () => { loaded = true; throw new Error("no"); }, entries: [assistantEntry("a"), assistantEntry("b", { input: 0, cacheRead: 0, cacheWrite: 20000, output: 0 })] });
  h.ctx.mode = "print"; await h.run();
  assert.equal(loaded, false); assert.equal(h.panels, 0); assert.equal(h.notices.length, 1);
  assert.match(h.notices[0], /Cache · 2 次请求 · read .*write .*input .*异常 1/); assert.doesNotMatch(h.notices[0], /\n/);
});

it("refuses a second concurrent open and closes on session switch/shutdown", async () => {
  const h = harness({ entries: [assistantEntry("a")] });
  h.scripts.push(() => {});
  const pending = h.run();
  while (!h.current) await flush();
  await h.run(); assert.match(h.notices[0], /already open/); assert.equal(h.panels, 1);
  h.emit("session_start"); h.owner.close(); await pending; await flush();
  assert.equal(h.overlay, false);
  h.scripts.push(panel => panel.handleInput(keys.escape)); await h.run(); assert.equal(h.panels, 2);
  h.emit("session_shutdown"); assert.equal(h.overlay, false);
});

it("unavailable native layout fails closed with one notify and no overlay", async () => {
  const h = harness({ loadLayout: async () => { throw new Error("internal"); }, entries: [assistantEntry("a")] });
  await h.run(); assert.equal(h.panels, 0); assert.match(h.notices[0], /^Cache unavailable:.*no custom scrollbar fallback/);
});

it("default activation registers and closes pending overlay on shutdown", async () => {
  const h = harness(); h.scripts.push(() => {}); const pending = h.run();
  while (!h.current) await flush();
  h.owner.close(); await pending;
  assert.equal(h.overlay, false); assert.deepEqual(h.violations, []);
});

it("keeps all response-trace records associated with the same assistant node", () => {
  const message = assistantEntry("target");
  const trace = (id: string, status: number): SessionEntry => ({ type: "custom", id, parentId: null, timestamp: "2026-12-02T06:00:00Z", customType: ENTRY_TYPE, data: { version: 2, targetEntryId: "target", status, attributes: { "x-trace-id": id }, provider: "p", api: "a", model: "m", receivedAt: "2026-12-02T06:00:00Z" } });
  const h = harness({ entries: [message, trace("retry", 429), trace("success", 200)] });
  const snapshot = loadCacheSnapshot(h.ctx, "branch");
  assert.equal(snapshot.details[0]?.trace?.status, 429);
  assert.equal(snapshot.details[0]?.additionalTraces?.[0]?.data.status, 200);
});
