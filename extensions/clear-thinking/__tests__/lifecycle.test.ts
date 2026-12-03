import assert from "node:assert/strict";
import { it } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { unitHost } from "./unit-host.ts";
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

it("tree/switch/fork/shutdown/agent/compaction changes cancel non-cooperative confirmation", async () => {
    for (const event of ["session_before_tree", "session_before_switch", "session_before_fork", "session_shutdown", "agent_start", "session_before_compact"]) {
        let resolve!: (value: boolean) => void;
        const host = unitHost({ confirm: () => new Promise<boolean>(done => { resolve = done; }) });
        try {
            const pending = host.run(); await flush(); assert.equal(host.confirmations.length, 1);
            await host.emit(event); await pending; resolve(true); await flush();
            assert.equal(host.text(), host.original, event); assert.equal(host.switches, 0, event);
        } finally { host.dispose(); }
    }
});

it("a newer command replaces only its predecessor's dialog", async () => {
    const replies: ((value: boolean) => void)[] = [];
    const host = unitHost({ confirm: () => new Promise<boolean>(done => replies.push(done)) });
    try {
        const first = host.run(); await flush(); const second = host.run(); await flush(); await first;
        assert.equal(replies.length, 2); replies[0](true); await flush(); assert.equal(host.text(), host.original);
        replies[1](false); await second; assert.equal(host.text(), host.original); assert.equal(host.switches, 0);
    } finally { host.dispose(); }
});

it("source invalidation while waiting for idle never opens confirmation", async () => {
    let resolve!: () => void;
    const host = unitHost({ waitIdle: () => new Promise<void>(done => { resolve = done; }) });
    try {
        const pending = host.run(); await flush(); await host.emit("agent_start"); resolve(); await pending;
        assert.equal(host.confirmations.length, 0); assert.equal(host.text(), host.original);
    } finally { host.dispose(); }
});

it("no file, no dialogs and pending work are refused before mutation", async () => {
    for (const change of [
        (host: ReturnType<typeof unitHost>) => { host.ctx.sessionManager = SessionManager.inMemory(); },
        (host: ReturnType<typeof unitHost>) => { host.ctx.hasUI = false; },
        (host: ReturnType<typeof unitHost>) => { host.ctx.hasPendingMessages = () => true; },
    ]) {
        const host = unitHost();
        try { change(host); await host.run(); assert.equal(host.text(), host.original); assert.equal(host.confirmations.length, 0); assert.equal(host.switches, 0); }
        finally { host.dispose(); }
    }
});

it("a cancelled switch event does not permanently disable the current activation", async () => {
    const host = unitHost();
    try { await host.emit("session_before_switch"); await host.run(); assert.equal(host.switches, 1); }
    finally { host.dispose(); }
});
