import './host-env.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { registerWorktreeEnterTool, validateWorktreeEnterParams } from '../lib/worktree-enter.ts';
import { runtimeBaseline } from '../lib/initialization/engine.ts';
import { RUNTIME_TASKS_QUERY_ACTIVE, RUNTIME_TASKS_QUERY_ACTIVE_REPLY } from '../../runtime-tasks/active-task-query.ts';
import { SESSION_CD_REQUEST_EVENT } from '../../session-cd.ts';
import { copyRuntimeFixture, mockPython } from './runtime-fixture.mjs';

const aiPackage = findPackageJSON('@earendil-works/pi-ai', import.meta.resolve('@earendil-works/pi-coding-agent'));
const { validateToolArguments } = await import(new URL('./dist/index.js', pathToFileURL(aiPackage)).href);

function harness(root, counts = { subagent: 0, workflow: 0, bash: 0, monitor: 0 }) {
  const tools = new Map(), handlers = new Map(), listeners = new Map(), emitted = [];
  const on = (name, handler) => {
    handlers.set(name, handler);
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(handler);
    return () => listeners.get(name)?.delete(handler);
  };
  const emit = (name, payload) => {
    emitted.push({ name, payload });
    for (const handler of [...(listeners.get(name) ?? [])]) handler(payload);
    if (name === RUNTIME_TASKS_QUERY_ACTIVE) emit(RUNTIME_TASKS_QUERY_ACTIVE_REPLY, { requestId: payload.requestId, counts });
    if (name === SESSION_CD_REQUEST_EVENT) emit('session-cd:accepted', { requestId: payload.requestId });
  };
  const pi = {
    registerTool: tool => tools.set(tool.name, tool),
    on,
    events: { on, emit },
  };
  registerWorktreeEnterTool(pi);
  return { pi, tool: tools.get('trellis_worktree_enter'), handlers, emitted, ctx: { cwd: root } };
}

const text = result => result.content.map(item => item.type === 'text' ? item.text : '').join('\n');

const createArgs = (overrides = {}) => ({
  action: 'create',
  branch: 'feat/x',
  base: 'default',
  path: 'default',
  task: 'null',
  slug: 'null',
  target: 'null',
  resume_prompt: 'default',
  ...overrides,
});

const enterArgs = (overrides = {}) => ({
  action: 'enter',
  branch: 'null',
  base: 'null',
  path: 'null',
  task: 'null',
  slug: 'null',
  target: 'main',
  resume_prompt: 'default',
  ...overrides,
});

test('trellis_worktree_enter has a closed all-required sentinel schema and explicit alone-call guidance', t => {
  const root = copyRuntimeFixture(t, { git: true });
  const h = harness(root);
  const allFields = ['action', 'branch', 'base', 'path', 'task', 'slug', 'target', 'resume_prompt'];
  assert.equal(h.tool.name, 'trellis_worktree_enter');
  assert.equal(h.tool.executionMode, 'sequential');
  assert.equal(h.tool.parameters.additionalProperties, false);
  assert.deepEqual(h.tool.parameters.required, allFields);
  for (const field of allFields) {
    assert.notEqual(h.tool.parameters.properties[field].type, 'null');
    assert.equal(h.tool.parameters.properties[field].anyOf, undefined);
  }
  assert.match(h.tool.description, /alone.*never in parallel/i);
  assert.equal(h.tool.promptGuidelines.length, 1);
  assert.match(h.tool.promptGuidelines[0], /Call this tool alone/);
  assert.match(h.tool.promptGuidelines[0], /terminate: true/);

  assert.doesNotThrow(() => validateToolArguments(h.tool, { type: 'toolCall', id: 'create', name: h.tool.name, arguments: createArgs() }));
  assert.doesNotThrow(() => validateToolArguments(h.tool, { type: 'toolCall', id: 'enter', name: h.tool.name, arguments: enterArgs() }));
  // Host coerces JSON null to "null" for string schemas before validation.
  const coerced = validateToolArguments(h.tool, { type: 'toolCall', id: 'coerced', name: h.tool.name, arguments: enterArgs({ branch: null, base: null, path: null, task: null, slug: null, resume_prompt: null }) });
  assert.deepEqual(validateWorktreeEnterParams(coerced), { action: 'enter', target: 'main' });

  // Missing required fields or unknown fields reject at both host and direct boundaries.
  assert.throws(() => validateToolArguments(h.tool, { type: 'toolCall', id: 'missing', name: h.tool.name, arguments: { action: 'enter', target: 'main' } }), /required|branch/i);
  assert.throws(() => validateToolArguments(h.tool, { type: 'toolCall', id: 'bad', name: h.tool.name, arguments: enterArgs({ unknown: true }) }), /unknown|additional/i);
  assert.throws(() => validateWorktreeEnterParams({ action: 'enter', target: 'main' }), /must be provided/);
  assert.throws(() => validateWorktreeEnterParams(enterArgs({ branch: null })), /must not be JSON null/);
  assert.throws(() => validateWorktreeEnterParams(enterArgs({ branch: '' })), /is empty/);

  // Branch rules reject inapplicable non-"null" values and missing required branch values.
  assert.throws(() => validateWorktreeEnterParams(createArgs({ target: 'main' })), /target.*does not apply/);
  assert.throws(() => validateWorktreeEnterParams(createArgs({ branch: 'null' })), /branch.*is required/);
  assert.throws(() => validateWorktreeEnterParams(enterArgs({ branch: 'feat/x' })), /branch.*does not apply/);
  assert.throws(() => validateWorktreeEnterParams(enterArgs({ base: 'default' })), /base.*does not apply/);
  assert.throws(() => validateWorktreeEnterParams(enterArgs({ target: 'null' })), /target.*is required/);
});

test('active runtime tasks refuse before any worktree CLI effect or pending switch', async t => {
  const root = copyRuntimeFixture(t, { git: true });
  const h = harness(root, { subagent: 0, workflow: 1, bash: 2, monitor: 0 });
  let calls = 0;
  mockPython(t, root, () => { calls++; return { code: 0, stdout: '{}' }; });
  await assert.rejects(h.tool.execute('busy', enterArgs(), undefined, undefined, h.ctx), /workflow=1, bash=2/);
  assert.equal(calls, 0);
  await h.handlers.get('agent_settled')({}, h.ctx);
  assert.equal(h.emitted.filter(event => event.name === SESSION_CD_REQUEST_EVENT).length, 0);
});

test('create validates preflight, queues cd, returns terminate and switches on agent_settled', async t => {
  const root = copyRuntimeFixture(t, { git: true });
  const target = mkdtempSync(join(tmpdir(), 'pi-worktree-enter-target-'));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const h = harness(root);
  const calls = [];
  mockPython(t, root, (args, options) => {
    calls.push({ args, cwd: options.cwd });
    return { code: 0, stdout: JSON.stringify({ ok: true, worktreePath: target }) };
  });
  const result = await h.tool.execute('create', createArgs({
    branch: 'feat/login', base: 'origin/main', task: 'Login', slug: 'login', resume_prompt: 'Continue login',
  }), undefined, undefined, h.ctx);
  assert.equal(result.terminate, true);
  assert.match(text(result), /Queued in-place session switch/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cwd, root);
  assert.deepEqual(calls[0].args, [
    join(root, '.trellis/scripts/worktree.py'), 'create', '--branch', 'feat/login', '--confirm', '--json',
    '--base', 'origin/main', '--task', 'Login', '--slug', 'login',
  ]);
  assert.equal(h.emitted.filter(event => event.name === SESSION_CD_REQUEST_EVENT).length, 0);
  await h.handlers.get('agent_settled')({}, h.ctx);
  const requests = h.emitted.filter(event => event.name === SESSION_CD_REQUEST_EVENT);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].payload.targetDir, realpathSync(target));
  assert.equal(requests[0].payload.resumePrompt, 'Continue login');
});

test('enter resolves the main worktree by branch, defaults resumePrompt to continue, and triggers session-cd request', async t => {
  const root = copyRuntimeFixture(t, { git: true });
  const target = mkdtempSync(join(tmpdir(), 'pi-worktree-enter-main-'));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const h = harness(root);
  mockPython(t, root, args => {
    assert.equal(args[0], join(root, '.trellis/scripts/worktree.py'));
    assert.deepEqual(args.slice(1), ['list', '--json']);
    return { code: 0, stdout: JSON.stringify({ ok: true, worktrees: [{ path: target, branch: 'main', main: true }] }) };
  });
  const result = await h.tool.execute('enter', enterArgs(), undefined, undefined, h.ctx);
  assert.equal(result.terminate, true);
  assert.equal(result.details.targetDir, realpathSync(target));
  await h.handlers.get('agent_settled')({}, h.ctx);
  const request = h.emitted.find(event => event.name === SESSION_CD_REQUEST_EVENT);
  assert.equal(request.payload.targetDir, realpathSync(target));
  assert.equal(request.payload.resumePrompt, 'continue');
});

test('enter returns noop without terminating or switching when already in the target directory', async t => {
  const root = copyRuntimeFixture(t, { git: true });
  const h = harness(root);
  mockPython(t, root, args => {
    assert.equal(args[0], join(root, '.trellis/scripts/worktree.py'));
    assert.deepEqual(args.slice(1), ['list', '--json']);
    return { code: 0, stdout: JSON.stringify({ ok: true, worktrees: [{ path: root, branch: 'main', main: true }] }) };
  });
  const result = await h.tool.execute('enter', enterArgs(), undefined, undefined, h.ctx);
  assert.equal(result.terminate, undefined);
  assert.equal(result.details.noop, true);
  assert.equal(result.details.targetDir, realpathSync(root));
  assert.match(text(result), /Already in/);
  await h.handlers.get('agent_settled')({}, h.ctx);
  assert.equal(h.emitted.filter(event => event.name === SESSION_CD_REQUEST_EVENT).length, 0);
});

test('worktree tool runtime baseline and deployed manifest hashes stay consistent', t => {
  const root = copyRuntimeFixture(t, { git: true });
  const baseline = runtimeBaseline();
  const manifest = JSON.parse(readFileSync(join(root, '.trellis/.pi-trellis.json'), 'utf8'));
  assert.equal(manifest.runtimeReleaseId, baseline.releaseId);
  for (const [name, row] of Object.entries(baseline.files)) {
    assert.equal(manifest.files[`.trellis/scripts/${name}`].sha256, row.sha256, name);
  }
});
