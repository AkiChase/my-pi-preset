import assert from "node:assert/strict";
import { it } from "node:test";
import { InteractiveMode } from "../../task-ui/__tests__/editor-host.mjs";
import { unitHost } from "./unit-host.ts";
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

it("installed SDK confirmation selector defaults to Cancel; deletion needs an explicit second choice", async () => {
    for (const input of ["enter", "escape", "clear"]) {
        const host = unitHost();
        const mounted: { handleInput(input: string): void }[] = [], removed: unknown[] = [];
        const uiHost = {
            ui: { requestRender() {} },
            pushExtensionDialog(component: typeof mounted[number]) { mounted.push(component); },
            removeExtensionDialog(component: unknown) { removed.push(component); },
        };
        host.ctx.ui.select = InteractiveMode.prototype.showExtensionSelector.bind(uiHost);
        try {
            const pending = host.run(); await flush(); assert.equal(mounted.length, 1);
            if (input === "clear") mounted[0].handleInput("\x1b[B");
            mounted[0].handleInput(input === "escape" ? "\x1b" : "\r");
            await pending;
            assert.deepEqual(removed, mounted);
            if (input === "clear") assert.equal(host.switches, 1);
            else { assert.equal(host.switches, 0); assert.equal(host.text(), host.original); }
        } finally { host.dispose(); }
    }
});
