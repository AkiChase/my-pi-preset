import './host-env.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { stripTerminalSequences, visibleWidth } from '@earendil-works/pi-tui';
import { renderTrellisStateCard } from '../lib/state-renderer.ts';
import { trellisContextDetails, TRELLIS_CONTEXT_MESSAGE } from '../lib/model-context.ts';

const theme = {
  fg: (_tone, text) => text,
  bg: (_tone, text) => text,
  bold: text => text,
};

function makeMessage(state, content, parts) {
  return {
    role: 'custom',
    customType: TRELLIS_CONTEXT_MESSAGE,
    content,
    display: true,
    details: trellisContextDetails('/repo', state, parts),
    timestamp: Date.now(),
  };
}

test('trellis state card collapses to one heading line and expands to full context', () => {
  const startup = makeMessage(
    'No active task for this session.',
    '<session-overview>\nProject root: /repo\n</session-overview>\nNo active task for this session.',
    ['overview', 'workflow', 'state'],
  );
  const collapsed = renderTrellisStateCard(startup, { expanded: false, outputPad: 1 }, theme);
  const collapsedLines = collapsed.render(100).map(stripTerminalSequences).filter(line => line.trim().length > 0);
  assert.equal(collapsedLines.length, 1);
  assert.match(collapsedLines[0], /trellis\s+startup context\s+no active task/);

  const expanded = renderTrellisStateCard(startup, { expanded: true, outputPad: 1 }, theme);
  const expandedLines = expanded.render(100);
  for (const line of expandedLines) assert.ok(visibleWidth(line) <= 100);
  assert.match(expandedLines.map(stripTerminalSequences).join('\n'), /<session-overview>/);
});

test('trellis state card reflects active task transitions and error diagnostics safely', () => {
  const active = makeMessage(
    'Active task: .trellis/tasks/12-23-demo — Demo\nStatus: in_progress\n',
    'Active task: .trellis/tasks/12-23-demo — Demo\nStatus: in_progress\n\x1b[31mdetail\x1b[0m',
  );
  const activeLines = renderTrellisStateCard(active, { expanded: false, outputPad: 1 }, theme)
    .render(100).map(stripTerminalSequences).filter(line => line.trim().length > 0);
  assert.equal(activeLines.length, 1);
  assert.match(activeLines[0], /trellis\s+12-23-demo\s+in_progress/);

  const startupActive = makeMessage(
    'Active task: .trellis/tasks/12-23-demo — Demo\nStatus: planning\n',
    '<session-overview>\nActive task: 12-23-demo\n</session-overview>',
    ['overview', 'workflow', 'state'],
  );
  const startupActiveLines = renderTrellisStateCard(startupActive, { expanded: false, outputPad: 1 }, theme)
    .render(100).map(stripTerminalSequences).filter(line => line.trim().length > 0);
  assert.equal(startupActiveLines.length, 1);
  assert.match(startupActiveLines[0], /trellis\s+12-23-demo\s+planning · startup/);

  const expandedRaw = renderTrellisStateCard(active, { expanded: true, outputPad: 1 }, theme).render(100).join('\n');
  assert.doesNotMatch(expandedRaw, /\x1b\[31m/);

  const errorMsg = makeMessage('Status: task_error\nTrellis context diagnostic: broken', 'Status: task_error\nTrellis context diagnostic: broken');
  const errorLines = renderTrellisStateCard(errorMsg, { expanded: false, outputPad: 1 }, theme)
    .render(100).map(stripTerminalSequences).filter(line => line.trim().length > 0);
  assert.equal(errorLines.length, 1);
  assert.match(errorLines[0], /trellis\s+task state\s+error/);
});
