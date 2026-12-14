import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage, type Model, type TranscriptContext } from "@earendil-works/pi-ai";
import { stream as openai } from "@earendil-works/pi-ai/api/openai-responses";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import sessionCd from "../../session-cd.ts";
import { atomicReplaceSessionBytes, readSessionFile, rewrittenSessionBytes } from "../session-file.ts";

type Payload = { input?: unknown[]; messages?: unknown[]; system?: unknown; tools?: unknown };
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

async function serialize(context: TranscriptContext, model: Model<"openai-responses">): Promise<Payload> {
  let payload: Payload | undefined;
  let fetches = 0;
  const result = await openai(model, context, {
    apiKey: "offline", maxRetries: 0, cacheRetention: "none",
    fetch: async () => { fetches++; throw new Error("Unexpected HTTP request"); },
    onPayload: value => { payload = structuredClone(value) as Payload; throw new Error("Captured offline payload"); },
  }).result();
  assert.equal(fetches, 0);
  assert.equal(result.stopReason, "error");
  assert.equal(result.errorMessage, "Captured offline payload");
  assert.ok(payload);
  return payload;
}

it("real AgentSession replay keeps the leading provider payload byte-identical across cd and appends cwd-changed at the tail", { timeout: 60_000 }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "session-cd-sdk-")));
  const agentDir = join(root, "agent"), oldCwd = join(root, "old"), newCwd = join(root, "new"), otherCwd = join(root, "other"), sessionDir = join(root, "sessions");
  mkdirSync(agentDir); mkdirSync(oldCwd); mkdirSync(otherCwd); mkdirSync(sessionDir);
  writeFileSync(join(oldCwd, "AGENTS.md"), "OLD_AGENTS_BODY\n");
  execFileSync("git", ["-C", oldCwd, "init", "-q", "-b", "main"]);
  execFileSync("git", ["-C", oldCwd, "config", "user.name", "Test"]);
  execFileSync("git", ["-C", oldCwd, "config", "user.email", "test@example.com"]);
  execFileSync("git", ["-C", oldCwd, "add", "AGENTS.md"]);
  execFileSync("git", ["-C", oldCwd, "commit", "-qm", "init"]);
  execFileSync("git", ["-C", oldCwd, "worktree", "add", "-q", "-b", "feat/wt", newCwd, "main"]);
  writeFileSync(join(newCwd, "AGENTS.md"), "NEW_AGENTS_BODY\n");
  writeFileSync(join(otherCwd, "AGENTS.md"), "OTHER_PROJECT_AGENTS\n");
  const previousCwd = process.cwd(), previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  const sessions: Awaited<ReturnType<typeof createAgentSession>>["session"][] = [];
  t.after(() => {
    for (const session of sessions) session.dispose();
    process.chdir(previousCwd);
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    rmSync(root, { recursive: true, force: true });
  });

  const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null,
    modelsStorePath: join(agentDir, "models-store.json"), refreshOnCreate: false, allowModelNetwork: false });
  const payloads: Payload[] = [];
  const errors: unknown[] = [];
  let model!: Model<"openai-responses">;
  runtime.registerProvider("session-cd-fixture", { api: "openai-responses", baseUrl: "https://offline.invalid/v1", apiKey: "offline",
    models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], contextWindow: 400_000, maxTokens: 8192,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, compat: { supportsMidConvoSystemMessages: false } }],
    streamSimple: (_model, context) => {
      const stream = createAssistantMessageEventStream();
      void (async () => {
        try {
          payloads.push(await serialize(context, model));
          const message: AssistantMessage = { role: "assistant", api: "openai-responses", provider: "session-cd-fixture", model: "fixture",
            content: [{ type: "text", text: "Local answer" }], timestamp: Date.now(), stopReason: "stop", usage };
          stream.push({ type: "done", reason: "stop", message }); stream.end(message);
        } catch (error) {
          errors.push(error);
          const message: AssistantMessage = { role: "assistant", api: "openai-responses", provider: "session-cd-fixture", model: "fixture",
            content: [], timestamp: Date.now(), stopReason: "error", errorMessage: String(error), usage };
          stream.push({ type: "error", reason: "error", error: message }); stream.end(message);
        }
      })();
      return stream;
    },
  });
  model = runtime.getModel("session-cd-fixture", "fixture") as Model<"openai-responses">;
  assert.ok(model);

  async function create(cwd: string, manager: SessionManager) {
    const settings = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
    const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings,
      noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true,
      extensionFactories: [sessionCd], systemPrompt: "Fixed fixture policy" });
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    const { session } = await createAgentSession({ cwd, agentDir, resourceLoader: loader, settingsManager: settings,
      modelRuntime: runtime, model, sessionManager: manager, noTools: "builtin" });
    sessions.push(session);
    await session.bindExtensions({ mode: "print", onError: error => { errors.push(error); } });
    return session;
  }

  process.chdir(oldCwd);
  const firstManager = SessionManager.create(oldCwd, sessionDir);
  const first = await create(oldCwd, firstManager);
  await first.prompt("First request");
  assert.deepEqual(errors, []);
  assert.equal(payloads.length, 1);
  const file = firstManager.getSessionFile()!;
  assert.ok(file);
  first.dispose();

  const snapshot = readSessionFile(file);
  atomicReplaceSessionBytes(snapshot, rewrittenSessionBytes(snapshot, newCwd));
  process.chdir(newCwd);
  const secondManager = SessionManager.open(file, sessionDir);
  assert.equal(secondManager.getCwd(), newCwd);
  const second = await create(newCwd, secondManager);
  await second.prompt("Second request");
  assert.deepEqual(errors, []);
  assert.equal(payloads.length, 2);

  const before = payloads[0]!, after = payloads[1]!;
  assert.deepEqual(after.system, before.system);
  assert.deepEqual(after.tools, before.tools);
  const beforeInput = before.input ?? before.messages!;
  const afterInput = after.input ?? after.messages!;
  assert.deepEqual(afterInput.slice(0, beforeInput.length), beforeInput);
  const changedIndex = afterInput.findIndex(value => JSON.stringify(value).includes("<cwd-changed>"));
  assert.ok(changedIndex >= beforeInput.length, "directory notice is appended after the complete old request prefix");
  assert.equal(changedIndex, afterInput.length - 1, "notice is the final trailing context message");
  assert.match(JSON.stringify(afterInput[changedIndex]), /NEW_AGENTS_BODY/);
  assert.doesNotMatch(JSON.stringify(afterInput[changedIndex]), /OLD_AGENTS_BODY/);
  assert.match(readFileSync(file, "utf8"), /preset\.session-cd\.baseline\.v1/);
  second.dispose();

  // Cross-project switch reloads the leading system prompt instead of pinning the old repository's rules.
  const crossSnapshot = readSessionFile(file);
  atomicReplaceSessionBytes(crossSnapshot, rewrittenSessionBytes(crossSnapshot, otherCwd));
  process.chdir(otherCwd);
  const thirdManager = SessionManager.open(file, sessionDir);
  const third = await create(otherCwd, thirdManager);
  await third.prompt("Third request");
  assert.deepEqual(errors, []);
  assert.equal(payloads.length, 3);
  const crossInput = payloads[2]!.input ?? payloads[2]!.messages!;
  assert.match(JSON.stringify(crossInput[0]), /OTHER_PROJECT_AGENTS/);
  assert.doesNotMatch(JSON.stringify(crossInput[0]), /OLD_AGENTS_BODY/);
});
