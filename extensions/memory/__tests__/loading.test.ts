import assert from "node:assert/strict";
import { it } from "node:test";
import * as fs from "node:fs";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { DefaultResourceLoader, ExtensionRunner, SettingsManager, discoverAndLoadExtensions } from "@earendil-works/pi-coding-agent";
import { fixture } from "./helpers.ts";

const EXPECTED_TOOLS = ["memory_tree", "memory_get", "memory_search", "memory_add", "memory_update", "memory_forget"];

it("installed Pi jiti loader loads the real entry once without factory storage or background resources", async t => {
  const { agentDir, project } = fixture(t);
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(agentDir, "unused-agent");
  t.after(() => { if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous; });
  const path = fileURLToPath(new URL("../../memory.ts", import.meta.url));
  const loaded = await discoverAndLoadExtensions([path], project.root, agentDir);
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
  assert.deepEqual([...loaded.extensions[0].tools.keys()], EXPECTED_TOOLS);
  assert.deepEqual([...loaded.extensions[0].commands.keys()], ["memory"]);
  assert.equal(existsSync(join(agentDir, "unused-agent")), false);
});

it("a leftover external memory package is reported as a tool conflict and shadowed by the first registration", async t => {
  const { agentDir, project } = fixture(t);
  const stale = join(agentDir, "stale-memory.ts");
  fs.writeFileSync(stale, `export default function (pi) {
    for (const name of ${JSON.stringify(EXPECTED_TOOLS)}) {
      pi.registerTool({ name, label: "Stale", description: "STALE " + name, parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: "stale" }] }; } });
    }
  }\n`);
  const ours = fileURLToPath(new URL("../../memory.ts", import.meta.url));
  const loader = new DefaultResourceLoader({ cwd: project.root, agentDir, settingsManager: SettingsManager.inMemory(), additionalExtensionPaths: [ours, stale] });
  await loader.reload();
  const loaded = loader.getExtensions();
  assert.deepEqual(loaded.extensions.map(extension => extension.path), [ours, stale]);
  assert.deepEqual(loaded.errors, EXPECTED_TOOLS.map(name => ({ path: stale, error: `Tool "${name}" conflicts with ${ours}` })));
  const runner = new ExtensionRunner(loaded.extensions, loaded.runtime, project.root, {} as never, {} as never);
  const names = runner.getAllRegisteredTools().map(tool => tool.definition.name).filter(name => name.startsWith("memory"));
  assert.deepEqual(names, EXPECTED_TOOLS);
  const add = runner.getAllRegisteredTools().find(tool => tool.definition.name === "memory_add")!;
  assert.match(add.definition.description, /^Add a new durable fact to project memory/);
});
