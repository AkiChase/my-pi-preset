import { it } from "node:test";
import assert from "node:assert/strict";
import { TaskCoordinator } from "../coordinator.ts";
import { taskKey } from "../types.ts";

const identity = { sourceId: "process", taskId: "job", runId: "run" };

void it("namespaces IDs and run revisions without separator collisions", () => {
    assert.notEqual(taskKey(identity), taskKey({ ...identity, sourceId: "agent" }));
    assert.notEqual(taskKey(identity), taskKey({ ...identity, runId: "resumed" }));
    assert.notEqual(taskKey({ sourceId: "a:b", taskId: "c", runId: "d" }), taskKey({ sourceId: "a", taskId: "b:c", runId: "d" }));
});

void it("detaches all launch/retrieval leases exactly once and removes parent signals synchronously", async () => {
    const coordinator = new TaskCoordinator();
    const signal = new AbortController();
    let detach = 0;
    let stop = 0;
    let cleanup = 0;
    let notifications = 0;
    const unsubscribe = coordinator.subscribeWaits(() => { notifications++; });
    const launch = coordinator.registerWait<number>({ identity, label: "shell", kind: "launch", signal: signal.signal,
        onDetach: () => { detach++; }, onInterrupt: () => { stop++; }, cleanup: () => { cleanup++; } });
    const retrieval = coordinator.registerWait({ identity, label: "result", kind: "retrieval", signal: signal.signal,
        onDetach: () => { detach++; }, onInterrupt: () => { stop++; }, cleanup: () => { cleanup++; } });
    assert.equal(coordinator.countWaits(identity), 2);
    assert.equal(coordinator.detachAll(), 2);
    signal.abort();
    assert.equal(coordinator.detachAll(), 0);
    assert.equal(launch.complete(42), false);
    assert.equal(retrieval.interrupt(), false);
    assert.equal((await launch.result).kind, "detached");
    assert.equal((await retrieval.result).kind, "detached");
    assert.equal(detach, 1, "retrieval must never promote the execution");
    assert.equal(stop, 0);
    assert.equal(cleanup, 2);
    assert.equal(coordinator.waitCount, 0);
    assert.equal(notifications, 4);
    unsubscribe();
    coordinator.dispose();
});

for (const winner of ["completion", "detach"] as const) {
    void it(`${winner} wins the same-tick race with one result and one cleanup`, async () => {
        const coordinator = new TaskCoordinator();
        let consumed = 0;
        let detached = 0;
        let cleanups = 0;
        const lease = coordinator.registerWait<number>({ identity, label: "shell", kind: "launch",
            onComplete: () => { consumed++; }, onDetach: () => { detached++; }, cleanup: () => { cleanups++; } });
        if (winner === "completion") { assert.equal(lease.complete(7), true); assert.equal(lease.detach(), false); }
        else { assert.equal(lease.detach(), true); assert.equal(lease.complete(7), false); }
        const outcome = await lease.result;
        assert.equal(outcome.kind, winner === "completion" ? "completed" : "detached");
        assert.equal(consumed + detached, 1);
        assert.equal(cleanups, 1);
        assert.equal(lease.dispose(), false);
        assert.equal(coordinator.waitCount, 0);
    });
}

void it("already-aborted signals interrupt launch only; retrieval never stops execution", async () => {
    const coordinator = new TaskCoordinator();
    const signal = new AbortController();
    signal.abort();
    let stopped = 0;
    for (const kind of ["launch", "retrieval"] as const) {
        const lease = coordinator.registerWait({ identity, label: kind, kind, signal: signal.signal, onInterrupt: () => { stopped++; } });
        assert.equal(lease.settled, true);
        assert.equal((await lease.result).kind, "interrupted");
    }
    assert.equal(stopped, 1);
    assert.equal(coordinator.waitCount, 0);
});

void it("epoch owner can cancel waits idempotently then admit new waits; final disposal prevents admission", async () => {
    const coordinator = new TaskCoordinator();
    let cleanup = 0;
    let stop = 0;
    const old = coordinator.registerWait({ identity, label: "old", kind: "launch", onDispose: () => { stop++; }, cleanup: () => { cleanup++; } });
    coordinator.cancelWaits();
    coordinator.cancelWaits();
    assert.equal((await old.result).kind, "disposed");
    const next = coordinator.registerWait({ identity, label: "new", kind: "retrieval", cleanup: () => { cleanup++; } });
    coordinator.dispose();
    coordinator.dispose();
    assert.equal((await next.result).kind, "disposed");
    assert.equal(stop, 1);
    assert.equal(cleanup, 2);
    assert.throws(() => coordinator.registerWait({ identity, label: "late", kind: "launch" }), /disposed/);
});

void it("callback/cleanup failures still settle the lease and cannot starve sibling detach or disposal", async t => {
    t.mock.method(console, "error", () => {});
    const coordinator = new TaskCoordinator();
    const failed = coordinator.registerWait({ identity, label: "failed", kind: "launch",
        onDetach: () => { throw new Error("detach callback"); }, cleanup: () => { throw new Error("cleanup"); } });
    const sibling = coordinator.registerWait({ identity, label: "sibling", kind: "retrieval" });
    assert.equal(coordinator.detachAll(), 2);
    assert.equal((await failed.result).kind, "detached");
    assert.equal((await sibling.result).kind, "detached");
    assert.equal(coordinator.waitCount, 0);
    assert.equal(failed.dispose(), false);
});

void it("forwards optional paging with bounded limits, preserves raw-only requests and rejects stale identities", () => {
    const coordinator = new TaskCoordinator();
    const requests: import("../types.ts").TaskDetailRequest[] = [];
    let current = true;
    const view = { ...identity, key: taskKey(identity), capabilities: { details: true, stop: false } } as import("../types.ts").TaskView;
    coordinator.registerSource({ sourceId: identity.sourceId, revision: 0, list: () => current ? [view] : [],
        detail: (_identity, request) => { requests.push(request!); return { text: "abcdef" }; }, stop: () => false, subscribe: () => () => {}, dispose() {} });
    assert.equal(coordinator.detail(identity, { limit: 2 })?.text, "ab");
    assert.equal("conversationPage" in requests[0]!, false);
    coordinator.detail(identity, { conversationPage: { direction: "before", cursor: "opaque", limit: 500 } });
    assert.deepEqual(requests[1]?.conversationPage, { direction: "before", cursor: "opaque", limit: 64 });
    assert.equal(coordinator.detail(identity, { conversationPage: { direction: "after" } }), undefined);
    assert.equal(coordinator.detail(identity, { conversationPage: { cursor: "x".repeat(257) } }), undefined);
    assert.equal(coordinator.detail({ ...identity, runId: "old" }, { conversationPage: {} }), undefined);
    assert.equal(requests.length, 2);
    current = false; assert.equal(coordinator.detail(identity), undefined);
    coordinator.dispose();
});

for (const phase of ["before", "after"] as const) void it(`detail fences source.list reentrancy ${phase} the read`, () => {
    const coordinator = new TaskCoordinator();
    let lists = 0, reads = 0;
    const view = { ...identity, key: taskKey(identity), capabilities: { details: true, stop: false } } as import("../types.ts").TaskView;
    coordinator.registerSource({ sourceId: identity.sourceId, revision: 0,
        list() { lists++; if (lists === (phase === "before" ? 1 : 2)) coordinator.freezeAdmission(); return [view]; },
        detail() { reads++; return { text: "stale" }; }, stop: () => false, subscribe: () => () => {}, dispose() {} });
    assert.equal(coordinator.detail(identity), undefined);
    assert.equal(reads, phase === "before" ? 0 : 1);
    coordinator.dispose();
});

void it("detachWaits ends only the waits of one execution and passes the reason", async () => {
    const coordinator = new TaskCoordinator();
    const reasons: string[] = [];
    const other = { ...identity, runId: "other" };
    const launch = coordinator.registerWait<number>({ identity, label: "a", kind: "launch", onDetach: reason => { reasons.push(reason); } });
    const retrieval = coordinator.registerWait<number>({ identity, label: "b", kind: "retrieval" });
    const unrelated = coordinator.registerWait<number>({ identity: other, label: "c", kind: "retrieval" });
    assert.equal(coordinator.detachWaits(identity, "message"), 2);
    assert.deepEqual(await launch.result, { kind: "detached", reason: "message" });
    assert.deepEqual(await retrieval.result, { kind: "detached", reason: "message" });
    assert.deepEqual(reasons, ["message"]);
    assert.equal(unrelated.settled, false);
    assert.equal(coordinator.detachWaits(identity, "message"), 0);
    assert.equal(coordinator.countWaits(other), 1);
    unrelated.dispose();
    coordinator.dispose();
});

void it("optional history routes only listed history identities, bounds requests and fences closure/reentrancy", () => {
    for (const reenter of ["none", "before", "after"] as const) {
        const coordinator = new TaskCoordinator();
        const historyIdentity = { ...identity, runId: "history" };
        const view = { ...historyIdentity, key: taskKey(historyIdentity), capabilities: { stop: false, details: true } } as import("../types.ts").TaskView;
        let listed = true, calls = 0, reads = 0;
        const requests: import("../types.ts").TaskDetailRequest[] = [];
        coordinator.registerSource({ sourceId: identity.sourceId, revision: 0, list: () => [], detail: () => { throw new Error("active detail is not history"); },
            history() { calls++; if (calls === (reenter === "before" ? 2 : reenter === "after" ? 3 : -1)) coordinator.freezeAdmission(); return listed ? [view] : []; },
            historyError: () => "history error",
            historyDetail(_identity, request) { reads++; requests.push(request!); return { text: "x".repeat(20_000) }; },
            stop: () => { throw new Error("no history actions"); }, subscribe: () => () => {}, dispose() {} });
        assert.equal(coordinator.history().length, 1); assert.deepEqual(coordinator.historyErrors(), ["history error"]);
        const detail = coordinator.historyDetail(historyIdentity, { limit: 3, conversationPage: { limit: 1000 } });
        assert.equal(detail?.text, reenter === "none" ? "xxx" : undefined);
        assert.equal(reads, reenter === "before" ? 0 : 1);
        if (reads) assert.equal(requests[0]?.conversationPage?.limit, 64);
        assert.equal(coordinator.detail(historyIdentity), undefined); assert.equal(coordinator.stop(historyIdentity), false);
        assert.equal(coordinator.historyDetail({ ...historyIdentity, runId: "stale" }), undefined);
        listed = false; assert.equal(coordinator.historyDetail(historyIdentity), undefined);
        coordinator.dispose(); assert.deepEqual(coordinator.history(), []); assert.deepEqual(coordinator.historyErrors(), []); assert.equal(coordinator.historyDetail(historyIdentity), undefined);
    }
    const coordinator = new TaskCoordinator();
    coordinator.registerSource({ sourceId: "optional", revision: 0, list: () => [], detail: () => undefined, stop: () => false, subscribe: () => () => {}, dispose() {} });
    assert.deepEqual(coordinator.history(), []); coordinator.dispose();
});

void it("the wait cap releases a wait with reason timeout and never touches execution", async () => {
    const coordinator = new TaskCoordinator({ waitCapMs: 20 });
    try {
        const stops: string[] = [];
        const lease = coordinator.registerWait<number>({ identity, label: "shell", kind: "launch",
            onDetach: (reason) => { stops.push(`detach:${reason}`); }, onInterrupt: () => { stops.push("interrupt"); } });
        const outcome = await lease.result;
        assert.deepEqual(outcome, { kind: "detached", reason: "timeout" });
        assert.deepEqual(stops, ["detach:timeout"]);
        assert.equal(coordinator.waitCount, 0);
        assert.equal(lease.complete(1), false);
        assert.equal(coordinator.waitCapMs, 20);
    } finally { coordinator.dispose(); }
});

void it("completion before the cap clears the timer and a released cap never re-fires", async () => {
    const coordinator = new TaskCoordinator({ waitCapMs: 15 });
    try {
        let detached = 0;
        let cleanups = 0;
        const lease = coordinator.registerWait<number>({ identity, label: "result", kind: "retrieval",
            onDetach: () => { detached++; }, cleanup: () => { cleanups++; } });
        assert.equal(lease.complete(9), true);
        assert.deepEqual(await lease.result, { kind: "completed", value: 9 });
        await new Promise((resolve) => setTimeout(resolve, 40));
        assert.equal(detached + cleanups, 1, "cleanup ran once and the cap timer never fired");
        coordinator.setWaitCapMs(10);
        const capped = coordinator.registerWait<number>({ identity, label: "bounded", kind: "retrieval" });
        coordinator.setWaitCapMs(0);
        assert.deepEqual(await capped.result, { kind: "detached", reason: "timeout" });
        const unbounded = coordinator.registerWait<number>({ identity, label: "free", kind: "retrieval" });
        await new Promise((resolve) => setTimeout(resolve, 40));
        assert.equal(unbounded.settled, false, "0 disables the bound for waits registered afterwards");
        unbounded.dispose();
    } finally { coordinator.dispose(); }
});

void it("a non-finite or negative cap means unbounded", async () => {
    for (const cap of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
        const coordinator = new TaskCoordinator({ waitCapMs: cap });
        try {
            assert.equal(coordinator.waitCapMs, 0);
            const lease = coordinator.registerWait<number>({ identity, label: "x", kind: "retrieval" });
            await new Promise((resolve) => setTimeout(resolve, 10));
            assert.equal(lease.settled, false);
            lease.dispose();
        } finally { coordinator.dispose(); }
    }
});
