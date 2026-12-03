import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionManager, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import clearThinking, { SUPPORTED_HOST_VERSION } from "../index.ts";
import { entry, jsonl, reply, signed } from "./fixtures.ts";

type Callback = (event: any, ctx: ExtensionCommandContext) => unknown;
export function unitHost(options: { source?: string; confirm?: () => Promise<boolean>; hostVersion?: string; shutdown?: (manager: SessionManager, count: number) => void; cancelledSwitch?: boolean; cancelSecondSwitch?: boolean; notifyFails?: boolean; waitIdle?: () => Promise<void> } = {}) {
    const directory = mkdtempSync(join(tmpdir(), "clear-thinking-command-"));
    const file = join(directory, "session.jsonl");
    const original = options.source ?? jsonl(entry("a", null, { type: "message", message: reply(signed() as Parameters<typeof reply>[0]) }));
    writeFileSync(file, original);
    let manager = SessionManager.open(file);
    const handlers = new Map<string, Callback[]>();
    const commands = new Map<string, { handler(args: string, ctx: ExtensionCommandContext): Promise<void> }>();
    const renderers = new Map<string, any>();
    const notifications: { message: string; type: string }[] = [];
    const confirmations: string[] = [];
    let switches = 0;
    let staleReads = 0;
    let ctx: ExtensionCommandContext;
    const emit = async (type: string, event: Record<string, unknown> = {}, context = ctx) => {
        for (const handler of handlers.get(type) ?? []) await handler({ type, ...event }, context);
    };
    const pi = {
        on(type: string, handler: Callback) { handlers.set(type, [...handlers.get(type) ?? [], handler]); },
        registerCommand(name: string, definition: { handler(args: string, ctx: ExtensionCommandContext): Promise<void> }) { commands.set(name, definition); },
        registerEntryRenderer(name: string, renderer: any) { renderers.set(name, renderer); },
        appendEntry(type: string, data: unknown) { manager.appendCustomEntry(type, data); },
    } as unknown as ExtensionAPI;
    function context(localManager: SessionManager) {
        let active = true;
        const value = {
            sessionManager: localManager, mode: "tui", hasUI: true,
            model: { provider: "fixture", id: "fixture" }, thinkingLevel: "off", cwd: directory,
            isIdle: () => true, hasPendingMessages: () => false,
            waitForIdle: options.waitIdle ?? (async () => {}),
            ui: {
                select: async (message: string, _choices: string[]) => { confirmations.push(message); return (options.confirm ? await options.confirm() : true) ? "Clear permanently" : "Cancel"; },
                notify: (message: string, type: string) => { notifications.push({ message, type }); if (options.notifyFails) throw new Error("notification sink unavailable"); },
            },
            navigateTree: async (id: string) => { localManager.branch(id); return { cancelled: false }; },
            switchSession: async (_file: string, settings: { withSession?: (fresh: ExtensionCommandContext) => Promise<void> }) => {
                await emit("session_before_switch", {}, proxy);
                if (options.cancelledSwitch || (options.cancelSecondSwitch && switches === 1)) return { cancelled: true };
                const next = SessionManager.open(file);
                switches++;
                options.shutdown?.(localManager, switches);
                active = false;
                manager = next;
                ctx = context(next);
                await settings.withSession?.(ctx);
                return { cancelled: false };
            },
        };
        const proxy = new Proxy(value, { get(target, key, receiver) {
            if (!active) { staleReads++; throw new Error("Stale context access"); }
            return Reflect.get(target, key, receiver);
        } }) as unknown as ExtensionCommandContext;
        return proxy;
    }
    ctx = context(manager);
    clearThinking(pi, options.hostVersion ?? SUPPORTED_HOST_VERSION);
    return {
        file, directory, original, pi, commands, renderers, notifications, confirmations, emit,
        get ctx() { return ctx; }, get manager() { return manager; }, get switches() { return switches; }, get staleReads() { return staleReads; },
        run: (args = "") => commands.get("clear-thinking")!.handler(args, ctx),
        text: () => readFileSync(file, "utf8"),
        dispose: () => rmSync(directory, { recursive: true, force: true }),
    };
}
