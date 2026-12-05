import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createEventBus, SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import "./source-loader.mjs";
import { TaskCoordinator } from "../../task-ui/coordinator.ts";
import { taskTreeRows } from "../../task-ui/model.ts";
const { AgentManager } = await import("../src/agent-manager.ts");
const { createAgentTaskSource } = await import("../src/source.ts");
const { default: agentTasks } = await import("../src/index.ts");
const { allocatePersistentAgent, registryLocatorForRootSession, updatePersistentAgent } = await import("../src/subagent-registry.ts");

function fixture() {
    const dir = mkdtempSync(join(tmpdir(), "agent-history-"));
    const root = SessionManager.create(dir, dir);
    root.appendMessage({ role: "user", content: "root", timestamp: 0 });
    const locator = registryLocatorForRootSession(root.getSessionFile()!);
    const manager = new AgentManager(); manager.setRootRegistryLocator(locator);
    const coordinator = new TaskCoordinator();
    const source = createAgentTaskSource(manager, coordinator, new Map()); coordinator.registerSource(source);
    const seed = (parent?: string, description?: string, at = 1) => {
        const entry = allocatePersistentAgent(locator, "Explore", parent, { description, now: () => at });
        const session = SessionManager.create(dir, join(dir, "children"));
        session.appendMessage({ role: "user", content: "First prompt\nsecond line", timestamp: 0 });
        updatePersistentAgent(locator, entry.agentId, { status: "completed", sessionFile: session.getSessionFile()! }, at);
        return { id: entry.agentId, session, file: session.getSessionFile()! };
    };
    return { dir, locator, manager, coordinator, source, seed,
        async dispose() { coordinator.dispose(); await manager.dispose(); rmSync(dir, { recursive: true, force: true }); } };
}

it("hydration restores persisted descriptions and falls back for legacy entries", async () => {
    const f = fixture();
    try {
        const saved = f.seed(undefined, "Saved description"), legacy = f.seed();
        const restored = f.manager.hydratePersistentAgents(f.locator, null);
        assert.equal(restored.find(agent => agent.id === saved.id)?.description, "Saved description");
        assert.equal(restored.find(agent => agent.id === legacy.id)?.description, "Recovered Explore subagent");
    } finally { await f.dispose(); }
});

it("restart history reads all nesting, newest siblings first, without hydrating or mutating any files", async () => {
    const f = fixture();
    try {
        const parent = f.seed(undefined, "Saved description", 10), child = f.seed(parent.id, undefined, 30), grandchild = f.seed(child.id, "Grandchild", 20), sibling = f.seed(undefined, "Newest root", 40);
        const files = [f.locator.rootSessionFile, f.locator.registryFile, parent.file, child.file, grandchild.file, sibling.file];
        const before = files.map(file => [readFileSync(file, "utf8"), statSync(file).mtimeMs]);
        const listing = readdirSync(f.dir);
        assert.equal(f.manager.listAgents().length, 0);
        const rows = f.coordinator.history();
        assert.deepEqual(rows.map(row => row.taskId), [sibling.id, child.id, grandchild.id, parent.id]);
        assert.deepEqual(taskTreeRows(rows).map(row => [row.view.taskId, row.depth]), [[sibling.id, 0], [parent.id, 0], [child.id, 1], [grandchild.id, 2]]);
        assert.match(rows.find(row => row.taskId === child.id)!.description!, /First prompt$/);
        assert.ok(rows.every(row => row.runId === "history" && !row.capabilities.stop && !row.capabilities.steer && row.waitCount === 0));
        const row = rows.find(row => row.taskId === child.id)!;
        for (let i = 0; i < 150; i++) child.session.appendMessage({ role: "user", content: `message-${i}`, timestamp: i });
        const bytes = readFileSync(child.file, "utf8"), mtime = statSync(child.file).mtimeMs;
        let page = f.coordinator.historyDetail(row, { conversationPage: { limit: 11 } })!.conversationPage!;
        const entries = [...page.entries];
        while (page.hasOlder) {
            page = f.coordinator.historyDetail(row, { conversationPage: { direction: "before", cursor: page.before, limit: 11 } })!.conversationPage!;
            entries.unshift(...page.entries);
        }
        assert.equal(entries.length, 151); assert.equal(entries[0]?.kind, "user");
        assert.equal(f.coordinator.stop(row), false); assert.equal(f.coordinator.steer(row, "mutate"), false); assert.equal(f.coordinator.control(row, "resume"), false);
        assert.equal(f.manager.listAgents().length, 0, "history never hydrates a descendant");
        assert.equal(readFileSync(child.file, "utf8"), bytes); assert.equal(statSync(child.file).mtimeMs, mtime);
        assert.deepEqual(files.filter(file => file !== child.file).map(file => [readFileSync(file, "utf8"), statSync(file).mtimeMs]), before.filter((_, i) => files[i] !== child.file));
        assert.deepEqual(readdirSync(f.dir), listing);
        const restarted = new AgentManager(); restarted.setRootRegistryLocator(f.locator);
        const source = createAgentTaskSource(restarted, f.coordinator, new Map(), { observe: false });
        try { assert.equal(source.history!().length, 4); assert.equal(restarted.listAgents().length, 0); }
        finally { source.dispose(); await restarted.dispose(); }
    } finally { await f.dispose(); }
});

it("missing locator/registry, corrupt registry and missing/non-file session have explicit safe states", async () => {
    const f = fixture();
    try {
        f.manager.setRootRegistryLocator(); assert.deepEqual(f.coordinator.history(), []);
        f.manager.setRootRegistryLocator(f.locator); assert.deepEqual(f.coordinator.history(), []); assert.deepEqual(f.coordinator.historyErrors(), []);
        assert.equal(readdirSync(f.dir).length, 1, "reading absent history does not create a registry");
        const child = f.seed(); const row = f.coordinator.history()[0]!;
        rmSync(child.file);
        let detail = f.coordinator.historyDetail(row, { conversationPage: {} })!;
        assert.equal(detail.conversationPage?.status, "unavailable"); assert.match(detail.text, /Session file unavailable/); assert.equal(detail.path, child.file);
        mkdirSync(child.file);
        detail = f.coordinator.historyDetail(row)!; assert.equal(detail.conversationPage?.status, "unavailable");
        writeFileSync(f.locator.registryFile, "{corrupt");
        assert.deepEqual(f.coordinator.history(), []); assert.match(f.coordinator.historyErrors()[0]!, /Cannot read subagent registry/);
        assert.equal(f.coordinator.historyDetail(row), undefined); assert.equal(readFileSync(f.locator.registryFile, "utf8"), "{corrupt");
        rmSync(f.locator.registryFile); assert.deepEqual(f.coordinator.history(), []); assert.deepEqual(f.coordinator.historyErrors(), []);
        f.source.dispose(); assert.deepEqual(f.source.history!(), []); assert.equal(f.source.historyDetail!(row), undefined);
    } finally { await f.dispose(); }
});

it("bounded preview cache invalidates by file metadata, evicts beyond 256, and releases with the source", async () => {
    const f = fixture();
    try {
        const child = f.seed(), time = new Date(1_000_000);
        const prompt = (value: string) => JSON.stringify({ type: "message", message: { role: "user", content: value } }) + "\n";
        writeFileSync(child.file, prompt("cached-A")); utimesSync(child.file, time, time);
        assert.match(f.source.history!()[0]!.description!, /cached-A/);
        writeFileSync(child.file, prompt("cached-B")); utimesSync(child.file, time, time);
        assert.match(f.source.history!()[0]!.description!, /cached-A/, "same metadata uses the preview cache");
        appendFileSync(child.file, "\n"); assert.match(f.source.history!()[0]!.description!, /cached-B/, "size change invalidates");
        writeFileSync(child.file, prompt("cached-C")); utimesSync(child.file, time, time); f.source.history!();
        writeFileSync(child.file, prompt("cached-D")); utimesSync(child.file, time, time);
        for (let n = 0; n < 256; n++) f.seed(undefined, undefined, n + 2);
        f.source.history!(); assert.match(f.source.history!().find(row => row.taskId === child.id)!.description!, /cached-D/, "oldest preview is evicted beyond capacity");
        writeFileSync(child.file, prompt("cached-E")); utimesSync(child.file, time, time);
        f.source.dispose();
        const fresh = createAgentTaskSource(f.manager, f.coordinator, new Map(), { observe: false });
        try { assert.match(fresh.history!().find(row => row.taskId === child.id)!.description!, /cached-E/); }
        finally { fresh.dispose(); }
        const bounded = f.seed();
        writeFileSync(bounded.file, JSON.stringify({ type: "metadata", padding: "x".repeat(64 * 1024) }) + "\n" + prompt("OUTSIDE_READ_BUDGET"));
        const boundedSource = createAgentTaskSource(f.manager, f.coordinator, new Map(), { observe: false });
        try { assert.doesNotMatch(boundedSource.history!().find(row => row.taskId === bounded.id)!.description!, /OUTSIDE_READ_BUDGET/); }
        finally { boundedSource.dispose(); }
    } finally { await f.dispose(); }
});

it("session_start retains the root locator even before registry creation and after a malformed registry", async () => {
    const dir = mkdtempSync(join(tmpdir(), "history-start-")), coordinator = new TaskCoordinator();
    const handlers = new Map<string, ((event: never, ctx: ExtensionContext) => unknown)[]>();
    const pi = { events: createEventBus(), on(name: string, handler: (event: never, ctx: ExtensionContext) => unknown) { const list = handlers.get(name) ?? []; list.push(handler); handlers.set(name, list); },
        registerTool() {}, registerCommand() {}, registerFlag() {}, registerMessageRenderer() {}, registerEntryRenderer() {},
        getFlag: () => undefined, getAllTools: () => [], getActiveTools: () => [], sendMessage() {} } as unknown as ExtensionAPI;
    const session = SessionManager.create(dir, dir); session.appendMessage({ role: "user", content: "root", timestamp: 0 });
    const locator = registryLocatorForRootSession(session.getSessionFile()!);
    const ctx = { cwd: dir, mode: "print", hasUI: false, sessionManager: session } as unknown as ExtensionContext;
    try {
        agentTasks(pi, { coordinator });
        for (const handler of handlers.get("session_start") ?? []) await handler({} as never, ctx);
        assert.deepEqual(coordinator.history(), []);
        const entry = allocatePersistentAgent(locator, "Explore", undefined);
        updatePersistentAgent(locator, entry.agentId, { status: "completed" }, 1);
        assert.equal(coordinator.history()[0]?.taskId, entry.agentId, "no earlier registry was needed to set the root");
        writeFileSync(locator.registryFile, "invalid");
        for (const handler of handlers.get("session_start") ?? []) await handler({} as never, ctx);
        assert.deepEqual(coordinator.history(), []); assert.match(coordinator.historyErrors()[0]!, /Cannot read subagent registry/);
    } finally {
        for (const handler of handlers.get("session_shutdown") ?? []) await handler({} as never, ctx);
        coordinator.dispose(); rmSync(dir, { recursive: true, force: true });
    }
});

it("completed live sessions enter history after runner settlement, without waiting for session eviction", async () => {
    const dir = mkdtempSync(join(tmpdir(), "history-live-"));
    const root = SessionManager.create(dir, dir); root.appendMessage({ role: "user", content: "root", timestamp: 0 });
    const locator = registryLocatorForRootSession(root.getSessionFile()!);
    let finish!: (result: import("../src/agent-runner.ts").RunResult) => void;
    let session!: import("@earendil-works/pi-coding-agent").AgentSession;
    const manager = new AgentManager(undefined, 1, undefined, undefined, undefined, {
        runAgent: async (_ctx, _type, prompt, options) => {
            const persisted = SessionManager.create(dir, join(dir, "children")); persisted.appendMessage({ role: "user", content: prompt, timestamp: 1 });
            session = { sessionManager: persisted, messages: [], dispose() {}, subscribe: () => () => {} } as unknown as typeof session;
            options.onSessionCreated?.(session);
            return new Promise(resolve => { finish = resolve; });
        },
    });
    manager.setRootRegistryLocator(locator);
    const coordinator = new TaskCoordinator(), source = createAgentTaskSource(manager, coordinator, new Map()); coordinator.registerSource(source);
    try {
        const id = manager.spawn({} as ExtensionAPI, { cwd: dir, sessionManager: root } as unknown as ExtensionContext, "Explore", "prompt", { description: "Inspect", isBackground: true });
        assert.deepEqual(source.history!(), []);
        finish({ responseText: "done", session, aborted: false, steered: false });
        await manager.waitForAll();
        assert.equal(manager.getRecord(id)?.session, session, "session remains available for an explicit resume");
        assert.equal(source.history!()[0]?.taskId, id);
        const record = manager.getRecord(id)!;
        const live = record.session;
        const detail = coordinator.historyDetail(source.history!()[0]!, { conversationPage: {} })!;
        assert.equal(detail.conversationPage?.source, "transcript"); assert.equal(detail.conversation?.[0]?.kind, "user");
        assert.equal(record.session, live); assert.equal(record.resultConsumed, false); assert.equal(record.runId, "1");
    } finally { coordinator.dispose(); await manager.dispose(); rmSync(dir, { recursive: true, force: true }); }
});

it("direct history detail revalidates current root, status, entry and child scope without mutations", async () => {
    const f = fixture();
    try {
        const child = f.seed(), row = f.source.history!()[0]!;
        const before = readFileSync(child.file, "utf8"), mtime = statSync(child.file).mtimeMs;
        assert.ok(f.source.historyDetail!(row));
        f.manager.setRootRegistryLocator(); assert.equal(f.source.historyDetail!(row), undefined);
        f.manager.setRootRegistryLocator(registryLocatorForRootSession(join(f.dir, "other.jsonl")));
        assert.equal(f.source.historyDetail!(row), undefined);
        f.manager.setRootRegistryLocator(f.locator);
        updatePersistentAgent(f.locator, child.id, { status: "running" }, 2);
        assert.equal(f.source.historyDetail!(row), undefined);
        updatePersistentAgent(f.locator, child.id, { status: "completed" }, 3);
        const scoped = createAgentTaskSource(f.manager, f.coordinator, new Map(), { observe: false, filter: () => true });
        try { assert.deepEqual(scoped.history!(), []); assert.equal(scoped.historyDetail!(row), undefined); }
        finally { scoped.dispose(); }
        assert.ok(f.source.historyDetail!(row));
        rmSync(f.locator.registryFile); assert.equal(f.source.historyDetail!(row), undefined);
        assert.equal(readFileSync(child.file, "utf8"), before); assert.equal(statSync(child.file).mtimeMs, mtime);
    } finally { await f.dispose(); }
});

it("history metadata and unavailable diagnostics are bounded while copy paths remain exact", async () => {
    const f = fixture();
    try {
        const child = f.seed(), registry = JSON.parse(readFileSync(f.locator.registryFile, "utf8"));
        const path = join(f.dir, "\u001b]0;external-title\u0007" + "x".repeat(10_000) + ".jsonl");
        registry.agents[child.id].type = "T".repeat(10_000);
        registry.agents[child.id].sessionFile = path;
        writeFileSync(f.locator.registryFile, JSON.stringify(registry));
        const row = f.source.history!()[0]!, detail = f.source.historyDetail!(row)!;
        assert.ok(row.title.length <= 256); assert.ok(detail.text.length < 1_200);
        assert.equal(detail.path, path); assert.match(detail.text, /Press End to retry/);
        const badKey = "bad".repeat(10_000);
        registry.agents = { [badKey]: {} }; writeFileSync(f.locator.registryFile, JSON.stringify(registry));
        assert.deepEqual(f.source.history!(), []); assert.ok(f.source.historyError!()!.length <= 2_000);
    } finally { await f.dispose(); }
});
