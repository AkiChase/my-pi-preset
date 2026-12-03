import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

it("actual Pi loader registers one command, no tools/config, and no import-time resources", () => {
    const directory = mkdtempSync(`${tmpdir()}/clear-thinking-loader-`);
    const loader = new URL("./core/extensions/loader.js", import.meta.resolve("@earendil-works/pi-coding-agent"));
    try {
        const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
            import assert from "node:assert/strict";
            const { loadExtensionsCached } = await import(${JSON.stringify(loader.href)});
            const result = await loadExtensionsCached([${JSON.stringify(fileURLToPath(new URL("../../clear-thinking.ts", import.meta.url)))}], process.cwd());
            assert.deepEqual(result.errors, []);
            assert.equal(result.extensions.length, 1);
            const extension = result.extensions[0];
            assert.equal(extension.commands.size, 1);
            assert.ok(extension.commands.has("clear-thinking"));
            assert.equal(extension.tools.size, 0);
            assert.equal(extension.flags.size, 0);
            assert.equal(extension.handlers.get("agent_settled").length, 1);
            for (const handler of extension.handlers.get("session_shutdown")) await handler({}, {});
        `], { encoding: "utf8", timeout: 30000, env: { ...process.env, HOME: directory, PI_CODING_AGENT_DIR: directory } });
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
        assert.equal(result.error, undefined); assert.equal(result.signal, null);
        assert.deepEqual(readdirSync(directory), []);
    } finally { rmSync(directory, { recursive: true, force: true }); }
});
