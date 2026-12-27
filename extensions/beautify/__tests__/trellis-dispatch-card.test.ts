import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { TuiMainScreen, visibleWidth } from "@earendil-works/pi-tui";
import { ToolExecutionComponent, themeSdk } from "./renderer-host.mjs";
import { withToolCardTiming } from "../tool-card.ts";
import { createDispatchCardRenderers } from "../../trellis/lib/dispatch-card.ts";

const screen = new TuiMainScreen({
  columns: 120,
  rows: 40,
  kittyProtocolActive: false,
  start() {},
  stop() {},
  async drainInput() {},
  write() {},
  moveBy() {},
  hideCursor() {},
  showCursor() {},
  clearLine() {},
  clearFromCursor() {},
  clearScreen() {},
  setTitle() {},
  setProgress() {},
  setProgramStatus() {},
});
screen.requestRender = () => {};

const visibleRows = (component: InstanceType<typeof ToolExecutionComponent>, width = 110) =>
  component.render(width).map((row: string) => plain(row).trimEnd()).filter((row: string) => row.trim());

test("trellis_dispatch card aligns with subagent_run on dispatch lifecycle, timing and click toggle", () => {
  const base = createDispatchCardRenderers();
  assert.equal(base.renderShell, "self");
  const renderer = withToolCardTiming(base, ctx => ctx.durationMs === undefined
    ? { kind: "elapsed", durationMs: 1250 }
    : { kind: "execution", durationMs: ctx.durationMs });
  assert.ok(renderer, "createDispatchCardRenderers must support cooperative beautify timing");

  const args = {
    action: "dispatch",
    agent: "trellis-implement",
    task: "default",
    prompt: "SECRET_LONG_PROMPT_LINE_ONE\nSECOND_LINE_DETAILS",
    model: "default",
  };
  const component = new ToolExecutionComponent("trellis_dispatch", "Trellis Dispatch", args, { outputPad: 2 }, renderer, screen, "/fixture");

  const pending = visibleRows(component).join("\n");
  assert.match(pending, /trellis_dispatch/);
  assert.match(pending, /trellis-implement/);
  assert.match(pending, /Pending/);
  assert.doesNotMatch(pending, /SECRET_LONG_PROMPT/);
  assert.doesNotMatch(pending, /\bdefault\b/);

  component.markExecutionStarted();
  const running = visibleRows(component).join("\n");
  assert.match(running, /Running/);
  assert.match(running, /elapsed 1\.3s/);
  assert.doesNotMatch(running, /SECRET_LONG_PROMPT/);

  component.setExpanded(true);
  const runningExpanded = visibleRows(component).join("\n");
  assert.match(runningExpanded, /Role: trellis-implement/);
  assert.match(runningExpanded, /Prompt: SECRET_LONG_PROMPT_LINE_ONE/);
  component.setExpanded(false);

  const resultText = [
    "Agent ID: agent-42",
    "Directory: /repo/work",
    "Current checkout — no filesystem isolation. Coordinate overlapping edits.",
    "Use agent_manage status/output/wait with agent_id=agent-42; subagent_message uses agent_id/message for running agents.",
  ].join("\n");
  component.updateResult({
    content: [{ type: "text", text: resultText }],
    details: {
      action: "dispatch",
      agentId: "agent-42",
      mode: "source",
      cwd: "/repo/work",
      role: "trellis-implement",
      task: ".trellis/tasks/demo",
    },
    isError: false,
    durationMs: 2400,
  });

  const collapsed = visibleRows(component).join("\n");
  assert.match(collapsed, /trellis_dispatch/);
  assert.match(collapsed, /trellis-implement · \.trellis\/tasks\/demo/);
  assert.match(collapsed, /Completed/);
  assert.match(collapsed, /execution 2\.4s/);
  assert.match(collapsed, /⎿\s+Target: running in background \(ID: agent-42\)/);
  assert.doesNotMatch(collapsed, /Current checkout/);
  assert.doesNotMatch(collapsed, /SECRET_LONG_PROMPT/);
  assert.ok(component.render(110).some((row: string) => row.includes(themeSdk.theme.getBgAnsi("toolSuccessBg"))));

  // Whole-card click toggles expansion.
  const rendered = component.render(110);
  const bodyY = rendered.findIndex((row: string) => plain(row).includes("Target: running in background"));
  assert.ok(bodyY > 0);
  component.handleMouse({ type: "click", button: "left", x: 4, y: bodyY, width: 110, height: rendered.length });
  const expanded = visibleRows(component).join("\n");
  assert.match(expanded, /Directory: \/repo\/work/);
  assert.match(expanded, /Current checkout — no filesystem isolation/);
  assert.match(expanded, /Prompt: SECRET_LONG_PROMPT_LINE_ONE/);

  component.handleMouse({ type: "click", button: "left", x: 1, y: 1, width: 110, height: component.render(110).length });
  assert.doesNotMatch(visibleRows(component).join("\n"), /SECRET_LONG_PROMPT/);
});

test("trellis_dispatch card renders stop, explicit model, error and legacy/corrupt details safely", () => {
  const renderer = createDispatchCardRenderers();

  // Stop action omits sentinel arguments and renders target stop summary.
  const stopComp = new ToolExecutionComponent(
    "trellis_dispatch",
    "Trellis Dispatch",
    { action: "stop", agent: "null", task: ".trellis/tasks/demo", prompt: "null", model: "null" },
    { outputPad: 2 },
    renderer,
    screen,
    "/fixture",
  );
  stopComp.updateResult({
    content: [{ type: "text", text: "Stop requested through provider for agent-1, agent-2. Leases retained." }],
    details: { action: "stop", agentIds: ["agent-1", "agent-2"], task: ".trellis/tasks/demo", unidentified: 1 },
    isError: false,
    durationMs: 100,
  });
  const stopCollapsed = visibleRows(stopComp).join("\n");
  assert.match(stopCollapsed, /stop · \.trellis\/tasks\/demo/);
  assert.doesNotMatch(stopCollapsed, /\bnull\b/);
  assert.match(stopCollapsed, /⎿\s+Target: stop requested \(agent-1, agent-2\) \(\+1 unidentified\)/);
  stopComp.setExpanded(true);
  assert.match(visibleRows(stopComp).join("\n"), /Action: stop/);
  assert.match(visibleRows(stopComp).join("\n"), /Leases retained/);

  // Explicit model is shown in summary; error shows first-line Error summary when collapsed.
  const errComp = new ToolExecutionComponent(
    "trellis_dispatch",
    "Trellis Dispatch",
    { action: "dispatch", agent: "trellis-check", task: ".trellis/tasks/demo", prompt: "check", model: "sonnet" },
    { outputPad: 2 },
    renderer,
    screen,
    "/fixture",
  );
  errComp.updateResult({
    content: [{ type: "text", text: "Subagent provider unavailable\nsecond detail line" }],
    isError: true,
    durationMs: 50,
  });
  const errCollapsed = visibleRows(errComp).join("\n");
  assert.match(errCollapsed, /trellis-check · \.trellis\/tasks\/demo · sonnet/);
  assert.match(errCollapsed, /Failed/);
  assert.match(errCollapsed, /Error: Subagent provider unavailable/);
  assert.doesNotMatch(errCollapsed, /second detail line/);
  errComp.setExpanded(true);
  assert.match(visibleRows(errComp).join("\n"), /second detail line/);

  // Legacy details without `action` still render in aligned style.
  const legacyComp = new ToolExecutionComponent(
    "trellis_dispatch",
    "Trellis Dispatch",
    { action: "dispatch", agent: "trellis-research", task: "default", prompt: "find", model: "default" },
    { outputPad: 2 },
    renderer,
    screen,
    "/fixture",
  );
  legacyComp.updateResult({
    content: [{ type: "text", text: "Agent ID: legacy-7" }],
    details: { agentId: "legacy-7", mode: "source", cwd: "/legacy" },
    isError: false,
    durationMs: 20,
  });
  assert.match(visibleRows(legacyComp).join("\n"), /Target: running in background \(ID: legacy-7\)/);

  // Corrupt details fall back cleanly to 3-row preview without throwing.
  const corruptComp = new ToolExecutionComponent(
    "trellis_dispatch",
    "Trellis Dispatch",
    { action: "dispatch", agent: "trellis-implement", task: "default", prompt: "x", model: "default" },
    { outputPad: 2 },
    renderer,
    screen,
    "/fixture",
  );
  corruptComp.updateResult({
    content: [{ type: "text", text: "row 1\nrow 2\nrow 3\nrow 4\nrow 5" }],
    details: { agentId: 12345 },
    isError: false,
    durationMs: 10,
  });
  const corruptCollapsed = visibleRows(corruptComp).join("\n");
  assert.match(corruptCollapsed, /row 1/);
  assert.match(corruptCollapsed, /more lines/);
  assert.doesNotMatch(corruptCollapsed, /row 5/);
});

test("trellis_dispatch card sanitizes control sequences and respects narrow widths", () => {
  const renderer = createDispatchCardRenderers();
  const component = new ToolExecutionComponent(
    "trellis_dispatch",
    "Trellis Dispatch",
    {
      action: "dispatch",
      agent: "\x1b[31mtrellis-implement\x1b[0m",
      task: "\x1b]8;;https://evil.invalid\x07.trellis/tasks/中文任务\x1b]8;;\x07",
      prompt: "ignored\x1b[2J",
      model: "default",
    },
    { outputPad: 2 },
    renderer,
    screen,
    "/fixture",
  );
  component.updateResult({
    content: [{ type: "text", text: "Agent ID: a\x1b[31m1\x1b[0m" }],
    details: { action: "dispatch", agentId: "a\x1b[31m1\x1b[0m", mode: "source", cwd: "/repo" },
    isError: false,
    durationMs: 10,
  });

  for (const width of [32, 60, 100]) {
    for (const expanded of [false, true]) {
      component.setExpanded(expanded);
      const rows = component.render(width);
      for (const row of rows) {
        assert.ok(visibleWidth(row) <= width, `row exceeded width ${width}: ${plain(row)}`);
        assert.doesNotMatch(row, /\x1b\]8;;/, "OSC hyperlinks from untrusted input must be stripped");
        assert.doesNotMatch(row, /\x1b\[0m/, "truncated heading must not emit full SGR reset that clears card bg");
      }
    }
  }
});

test.after(() => screen.stop());
