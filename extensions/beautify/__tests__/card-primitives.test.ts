import assert from "node:assert/strict";
import { test } from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { createCardHeading, textPreview } from "../card-primitives.ts";
import { clip } from "../layout.ts";

const theme = { fg: (_tone: string, text: string) => text } as Theme;

test("card heading keeps marker and statistics when a narrow title must move them below the summary", () => {
  let suppliedWidth = -1;
  const heading = createCardHeading({
    identity: "subagent_run",
    summary: ({ availableWidth }) => {
      suppliedWidth = availableWidth;
      return "Review a very long rendering contract";
    },
    marker: { label: "Running", tone: "accent" },
    statistics: [{ label: "elapsed 12.4s", tone: "muted" }],
    expandHint: "alt+o expand",
    theme,
    context: { expanded: false },
  });

  const narrow = heading.render(24);
  assert.ok(suppliedWidth >= 0);
  assert.ok(narrow.length > 1);
  assert.match(narrow.join("\n"), /Running/);
  assert.match(narrow.join("\n"), /elapsed 12\.4s/);
  assert.doesNotMatch(narrow.join("\n"), /alt\+o/);
  assert.ok(narrow.every(row => visibleWidth(row) <= 24));

  const wide = heading.render(100).join("\n");
  assert.match(wide, /alt\+o expand/);
  assert.match(wide, /Running/);
  assert.match(wide, /elapsed 12\.4s/);
});

test("text preview counts rendered physical rows and preserves complete expanded text", () => {
  const source = "第一段 text ".repeat(24) + "\x1b]0;unsafe\x07";
  const collapsed = textPreview(source, 20, { expanded: false });
  assert.equal(collapsed.rows.length, 3);
  assert.equal(collapsed.hidden, true);
  assert.ok(collapsed.rows.every(row => visibleWidth(row) <= 20));
  assert.ok(collapsed.rows.every(row => !row.includes("\x1b]")));

  const expanded = textPreview(source, 20, { expanded: true });
  assert.ok(expanded.rows.length > 3);
  assert.equal(expanded.hidden, false);
  assert.ok(expanded.rows.every(row => visibleWidth(row) <= 20));
});

test("clip and card heading never emit full SGR resets that clear enclosing box backgrounds", () => {
  const plainClipped = clip("trellis-check · .trellis/tasks/12-26-feishu-group-chat-feature", 24);
  assert.ok(plainClipped.endsWith("›"));
  assert.doesNotMatch(plainClipped, /\x1b\[0m/);
  assert.ok(!plainClipped.includes("\x1b"), "plain text clip must not inject ANSI codes");

  const styledClipped = clip("\x1b[38;2;1;2;3mvery long highlighted code line\x1b[39m", 12);
  assert.doesNotMatch(styledClipped, /\x1b\[0m/);
  assert.match(styledClipped, /\x1b\[39;22;23;24;27;29m›/);

  const ansiTheme = { fg: (tone: string, value: string) => `\x1b[38;5;${tone === "accent" ? 141 : 71}m${value}\x1b[39m` } as Theme;
  const heading = createCardHeading({
    identity: "trellis_dispatch",
    summary: "trellis-check · .trellis/tasks/12-26-feishu-group-chat-feature",
    marker: { label: "Completed", tone: "success" },
    statistics: [{ label: "execution 0.5s", tone: "muted" }],
    theme: ansiTheme,
    context: { expanded: false },
  });
  const rows = heading.render(76);
  assert.equal(rows.length, 1);
  assert.match(rows[0]!, /›\x1b\[39m  /);
  assert.doesNotMatch(rows[0]!, /\x1b\[0m/);
});
