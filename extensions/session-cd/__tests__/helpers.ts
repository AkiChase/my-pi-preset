import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { SessionManager, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
type SwitchOptions = NonNullable<Parameters<ExtensionCommandContext["switchSession"]>[1]>;
type ReplacedSessionContext = Parameters<NonNullable<SwitchOptions["withSession"]>>[0];
import { RUNTIME_TASKS_QUERY_ACTIVE, RUNTIME_TASKS_QUERY_ACTIVE_REPLY, emptyActiveTaskCounts, type ActiveTaskCounts } from "../active-tasks.ts";

export interface Harness {
  root: string;
  oldCwd: string;
  newCwd: string;
  manager: SessionManager;
  file: string | undefined;
  pi: ExtensionAPI;
  ctx: ExtensionCommandContext;
  bus: Map<string, Set<(data: unknown) => void>>;
  counts: ActiveTaskCounts;
  notifications: Array<{ message: string; level: string }>;
  sent: Array<{ content: string; options: unknown }>;
  commands: Map<string, Parameters<ExtensionAPI["registerCommand"]>[1]>;
  handlers: Map<string, Array<(event: unknown, ctx: ExtensionCommandContext) => unknown>>;
  fresh: ReplacedSessionContext;
  setSwitch: (implementation: (file: string, options: { withSession?: (fresh: ReplacedSessionContext) => Promise<void> }) => Promise<{ cancelled: boolean }>) => void;
  emit: (name: string, event?: unknown, ctx?: ExtensionCommandContext) => Promise<unknown>;
}

export function harness(t: TestContext, options: { persisted?: boolean } = {}): Harness {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "session-cd-test-")));
  const oldCwd = join(root, "old"), newCwd = join(root, "new"), sessionDir = join(root, "sessions");
  mkdirSync(oldCwd); mkdirSync(newCwd); mkdirSync(sessionDir);
  const previousCwd = process.cwd();
  process.chdir(oldCwd);
  const manager = options.persisted === false ? SessionManager.inMemory(oldCwd) : SessionManager.create(oldCwd, sessionDir);
  if (options.persisted !== false) manager.appendMessage({ role: "user", content: "fixture", timestamp: Date.now() });
  const file = manager.getSessionFile();
  const bus = new Map<string, Set<(data: unknown) => void>>();
  const events = {
    on(name: string, handler: (data: unknown) => void) {
      const set = bus.get(name) ?? new Set<(data: unknown) => void>();
      set.add(handler); bus.set(name, set);
      return () => { set.delete(handler); };
    },
    emit(name: string, data: unknown) {
      for (const handler of [...bus.get(name) ?? []]) handler(data);
    },
  };
  const counts = emptyActiveTaskCounts();
  events.on(RUNTIME_TASKS_QUERY_ACTIVE, raw => {
    const requestId = (raw as { requestId?: unknown })?.requestId;
    if (typeof requestId === "string") events.emit(RUNTIME_TASKS_QUERY_ACTIVE_REPLY, { requestId, counts });
  });
  const notifications: Array<{ message: string; level: string }> = [];
  const sent: Array<{ content: string; options: unknown }> = [];
  const commands = new Map<string, Parameters<ExtensionAPI["registerCommand"]>[1]>();
  const handlers = new Map<string, Array<(event: unknown, ctx: ExtensionCommandContext) => unknown>>();
  const managerRef = manager;
  const pi = {
    events,
    registerCommand(name: string, command: Parameters<ExtensionAPI["registerCommand"]>[1]) { commands.set(name, command); },
    on(name: string, handler: (event: unknown, ctx: ExtensionCommandContext) => unknown) {
      const list = handlers.get(name) ?? []; list.push(handler); handlers.set(name, list);
      return () => { const index = list.indexOf(handler); if (index >= 0) list.splice(index, 1); };
    },
    appendEntry(customType: string, data: unknown) { managerRef.appendCustomEntry(customType, data); },
    sendUserMessage(content: string, options: unknown) { sent.push({ content, options }); },
  } as unknown as ExtensionAPI;
  const fresh = {
    cwd: newCwd,
    sessionManager: manager,
    ui: { notify: (message: string, level: string) => notifications.push({ message, level }) },
    sendUserMessage: async (content: string, options: unknown) => { sent.push({ content, options }); },
  } as unknown as ReplacedSessionContext;
  let switchImplementation: (file: string, settings: { withSession?: (fresh: ReplacedSessionContext) => Promise<void> }) => Promise<{ cancelled: boolean }> = async (_file, settings) => {
    await settings.withSession?.(fresh);
    return { cancelled: false };
  };
  const ctx = {
    cwd: oldCwd,
    sessionManager: manager,
    isIdle: () => true,
    ui: { notify: (message: string, level: string) => notifications.push({ message, level }) },
    switchSession: async (path: string, settings: { withSession?: (fresh: ReplacedSessionContext) => Promise<void> }) => switchImplementation(path, settings),
  } as unknown as ExtensionCommandContext;
  t.after(() => {
    process.chdir(previousCwd);
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root, oldCwd, newCwd, manager, file, pi, ctx, bus, counts, notifications, sent, commands, handlers, fresh,
    setSwitch(implementation) { switchImplementation = implementation; },
    async emit(name, event = {}, context = ctx) {
      let result: unknown;
      for (const handler of handlers.get(name) ?? []) result = await handler(event, context);
      return result;
    },
  };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

export function assertDirectoryCwd(h: Harness, expected: string): void {
  assert.equal(process.cwd(), expected);
}
