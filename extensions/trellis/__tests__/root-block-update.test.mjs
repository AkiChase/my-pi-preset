import './host-env.mjs';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { verifyRuntime, defaultTemplates, digest, appendBlock } from '../lib/initialization/engine.ts';
import { resourcePlan, applyResourcePlan, templatePlan } from '../lib/initialization/resources.ts';
import { collectDiagnostics } from '../lib/initialization/diagnostics.ts';
import { registerInitCommand } from '../lib/initialization/command.ts';
import { reviewRootBlocks } from '../lib/initialization/root-blocks.ts';
import { copyRuntimeFixture } from './runtime-fixture.mjs';

const block = readFileSync(new URL('../resources/templates/agents-block.md', import.meta.url), 'utf8').trimEnd();
const ignoreBlock = readFileSync(new URL('../resources/templates/root.gitignore-block.txt', import.meta.url), 'utf8').trimEnd();
const configBlock = readFileSync(new URL('../resources/templates/config-reference-block.yaml', import.meta.url), 'utf8').trimEnd();
const configTemplate = readFileSync(new URL('../resources/templates/config.yaml', import.meta.url), 'utf8');
const MANIFEST = '.trellis/.pi-trellis.json';
const put = (root, path, data) => writeFileSync(join(root, path), data);
const manifestOf = root => JSON.parse(readFileSync(join(root, MANIFEST), 'utf8'));
const saveManifest = (root, manifest) => put(root, MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
const oldBlock = '<!-- TRELLIS:START -->\n# Pi Trellis\n\nOld rules.\n<!-- TRELLIS:END -->';
const fixture = t => copyRuntimeFixture(t, { user: 'Dev' });
const rowOf = (plan, path) => plan.report.rows.find(row => row.path === path);
const backupsOf = root => join(root, '.trellis/.runtime/resource-backups');

test('config template is exactly the package defaults with the comment-only effective reference appended', () => {
 const blockBytes = readFileSync(new URL('../resources/templates/config-reference-block.yaml', import.meta.url));
 const defaults = configTemplate.slice(0, configTemplate.indexOf('# pi-trellis:config-reference:start'));
 assert.equal(configTemplate, appendBlock(Buffer.from(defaults), blockBytes, '# pi-trellis:config-reference:start', '# pi-trellis:config-reference:end').toString());
 assert.ok(configBlock.split('\n').every(line => line.startsWith('#')));
 assert.deepEqual([...configBlock.matchAll(/^# ([a-z_]+):/gm)].map(match => match[1]), [
  'session_commit_message', 'max_journal_lines', 'session_auto_commit', 'protect_default_branch',
  'protected_branches', 'hooks', 'packages', 'default_package', 'session',
 ]);
 for (const event of ['after_create', 'after_start', 'after_deactivate', 'after_archive']) assert.ok(configBlock.includes(event));
 assert.match(configBlock, /session_commit_message: "chore: record journal"/);
 assert.match(configBlock, /max_journal_lines: 2000/);
 assert.match(configBlock, /session_auto_commit: true/);
 assert.match(configBlock, /protect_default_branch: false/);
 assert.match(configBlock, /spec_scope:\s+# unset: scan all packages/);
 assert.doesNotMatch(configBlock, /context_injection|codex|prompt_injection|channel/);
});

test('config-reference markers in another root file are preserved conflicts; ordinary prose is safe', t => {
 for (const [path, ownBlock] of [['AGENTS.md', block], ['.gitignore', ignoreBlock]]) {
  const root = fixture(t), file = join(root, path);
  put(root, path, `${ownBlock}\n# See pi-trellis:config-reference for details.\n`);
  assert.equal(rowOf(resourcePlan(root, 'update'), path).state, 'Current block');
  put(root, path, `${ownBlock}\n# pi-trellis:config-reference:start\n`);
  const plan = resourcePlan(root, 'update');
  assert.equal(rowOf(plan, path).state, 'Malformed block — preserved');
  assert.ok(plan.report.conflicts.includes(path));
  assert.ok(!plan.changes.some(change => change.path === path));
  assert.equal(readFileSync(file, 'utf8'), `${ownBlock}\n# pi-trellis:config-reference:start\n`);
 }
});

test('initialized project blocks are current and produce no change', t => {
 const root = fixture(t), plan = resourcePlan(root, 'update');
 assert.equal(rowOf(plan, 'AGENTS.md').state, 'Current block');
 assert.equal(rowOf(plan, '.gitignore').state, 'Current block');
 assert.equal(rowOf(plan, '.trellis/config.yaml').state, 'Current template');
 assert.equal(reviewRootBlocks(path => path === '.trellis/config.yaml' ? { sha256: digest(readFileSync(join(root, path))), data: readFileSync(join(root, path)) } : undefined).find(row => row.path === '.trellis/config.yaml').state, 'Current block');
 assert.ok(!plan.changes.some(c => c.path === 'AGENTS.md' || c.path === '.gitignore' || c.path === '.trellis/config.yaml'));
 assert.equal(readFileSync(join(root, '.trellis/config.yaml'), 'utf8'), configTemplate);
 assert.doesNotMatch(configTemplate, /context_injection/);
 assert.equal(applyResourcePlan(plan), undefined);
 assert.equal(existsSync(backupsOf(root)), false);
 assert.equal(collectDiagnostics({ cwd: root }).items.find(i => i.id === 'inventory:root-block').status, 'pass');
});

test('outdated AGENTS block is backed up and replaced; surrounding bytes are preserved', t => {
 const root = fixture(t), file = join(root, 'AGENTS.md');
 const original = Buffer.from(`# Project\r\nprefix line\r\n\r\n${oldBlock}\r\n\r\n# Conventions\r\n- keep me\r\n`);
 writeFileSync(file, original); chmodSync(file, 0o640);
 const diagnostic = collectDiagnostics({ cwd: root }).items.find(i => i.id === 'inventory:root-block');
 assert.equal(diagnostic.status, 'issue'); assert.equal(diagnostic.severity, 'warning');
 assert.ok(diagnostic.evidence.includes('Block update: AGENTS.md'));
 assert.equal(rowOf(resourcePlan(root, 'repair'), 'AGENTS.md').state, 'Block update available');
 const plan = resourcePlan(root, 'update');
 assert.equal(rowOf(plan, 'AGENTS.md').state, 'Block update — backup and replace');
 assert.deepEqual(plan.report.conflicts, []);
 const backup = applyResourcePlan(plan);
 assert.match(backup, /^\.trellis\/\.runtime\/resource-backups\/[0-9a-f-]{36}$/);
 assert.deepEqual(readFileSync(join(root, backup, 'AGENTS.md')), original);
 assert.equal(statSync(join(root, backup, 'AGENTS.md')).mode & 0o777, 0o600);
 assert.equal(readFileSync(file, 'utf8'), `# Project\r\nprefix line\r\n\r\n${block}\r\n\r\n# Conventions\r\n- keep me\r\n`);
 assert.equal(statSync(file).mode & 0o777, 0o644);
 assert.ok(verifyRuntime(root));
 assert.equal(rowOf(resourcePlan(root, 'update'), 'AGENTS.md').state, 'Current block');
});

test('repair mode reports a stale block without writing', t => {
 const root = fixture(t), file = join(root, 'AGENTS.md');
 writeFileSync(file, `${oldBlock}\n`);
 applyResourcePlan(resourcePlan(root, 'repair'));
 assert.equal(readFileSync(file, 'utf8'), `${oldBlock}\n`);
 assert.equal(existsSync(backupsOf(root)), false);
});

test('a file without the block gets it appended after a backup; a missing file is created', t => {
 const root = fixture(t), file = join(root, 'AGENTS.md');
 writeFileSync(file, '# Project only\n');
 let plan = resourcePlan(root, 'update');
 assert.equal(rowOf(plan, 'AGENTS.md').state, 'Missing block — backup and restore');
 const backup = applyResourcePlan(plan);
 assert.equal(readFileSync(join(root, backup, 'AGENTS.md'), 'utf8'), '# Project only\n');
 assert.equal(readFileSync(file, 'utf8'), `# Project only\n${block}\n`);
 const other = fixture(t);
 writeFileSync(join(other, '.gitignore'), '');
 unlinkSync(join(other, 'AGENTS.md'));
 plan = resourcePlan(other, 'update');
 assert.equal(rowOf(plan, 'AGENTS.md').state, 'Missing block — will restore');
 applyResourcePlan(plan);
 assert.equal(readFileSync(join(other, 'AGENTS.md'), 'utf8'), `${block}\n`);
 assert.equal(readFileSync(join(other, '.gitignore'), 'utf8'), `${ignoreBlock}\n`);
});

test('outdated .gitignore block is refreshed like AGENTS.md', t => {
 const root = fixture(t), file = join(root, '.gitignore');
 writeFileSync(file, 'node_modules/\n# pi-trellis:ignore:start\nold\n# pi-trellis:ignore:end\ndist/\n');
 const backup = applyResourcePlan(resourcePlan(root, 'update'));
 assert.equal(readFileSync(file, 'utf8'), `node_modules/\n${ignoreBlock}\ndist/\n`);
 assert.match(readFileSync(join(root, backup, '.gitignore'), 'utf8'), /\nold\n/);
});

test('malformed blocks are preserved conflicts and nothing is written', t => {
 const root = fixture(t), file = join(root, 'AGENTS.md');
 const malformed = `${oldBlock}\n${oldBlock}\n`;
 writeFileSync(file, malformed);
 const plan = resourcePlan(root, 'update');
 assert.equal(rowOf(plan, 'AGENTS.md').state, 'Malformed block — preserved');
 assert.ok(plan.report.conflicts.includes('AGENTS.md'));
 assert.throws(() => applyResourcePlan(plan), /Modified managed files preserved/);
 assert.equal(readFileSync(file, 'utf8'), malformed);
 assert.equal(existsSync(backupsOf(root)), false);
 const item = collectDiagnostics({ cwd: root }).items.find(i => i.id === 'inventory:root-block');
 assert.equal(item.severity, 'error');
});

test('a symlinked root file is a preserved conflict, not an exception; nothing is written', t => {
 const root = fixture(t), file = join(root, 'AGENTS.md'), target = join(root, 'CLAUDE.md');
 renameSync(file, target); symlinkSync('CLAUDE.md', file);
 const before = readFileSync(target);
 const plan = resourcePlan(root, 'update');
 assert.equal(rowOf(plan, 'AGENTS.md').state, 'Unreadable file — preserved');
 assert.ok(plan.report.conflicts.includes('AGENTS.md'));
 assert.ok(!plan.changes.some(c => c.path === 'AGENTS.md'));
 assert.throws(() => applyResourcePlan(plan), /Modified managed files preserved/);
 assert.doesNotThrow(() => templatePlan(root, 'workflow'));
 assert.deepEqual(readFileSync(target), before);
 assert.equal(existsSync(backupsOf(root)), false);
 const item = collectDiagnostics({ cwd: root }).items.find(i => i.id === 'inventory:root-block');
 assert.equal(item.severity, 'error');
 assert.ok(item.evidence.some(line => line.startsWith('Unreadable file — preserved: AGENTS.md')));
});

test('a change after preview blocks publication without writing', t => {
 const root = fixture(t), file = join(root, 'AGENTS.md');
 writeFileSync(file, `${oldBlock}\n`);
 const plan = resourcePlan(root, 'update');
 writeFileSync(file, `${oldBlock}\nedited after preview\n`);
 assert.throws(() => applyResourcePlan(plan), /changed since preview/);
 assert.equal(readFileSync(file, 'utf8'), `${oldBlock}\nedited after preview\n`);
 assert.equal(existsSync(backupsOf(root)), false);
});


test('the preview signature covers the backup flag', t => {
 const root = fixture(t), file = join(root, 'AGENTS.md');
 writeFileSync(file, `${oldBlock}\n`);
 const plan = resourcePlan(root, 'update');
 plan.changes.find(c => c.path === 'AGENTS.md').backup = false;
 assert.throws(() => applyResourcePlan(plan), /changed since preview/);
 assert.equal(readFileSync(file, 'utf8'), `${oldBlock}\n`);
 assert.equal(existsSync(backupsOf(root)), false);
});

test('appended config block is separated from existing content by exactly one blank line', t => {
 for (const [tail, expected] of [['a: 1\n', 'a: 1\n\n'], ['a: 1\n\n', 'a: 1\n\n'], ['a: 1', 'a: 1\n\n']]) {
  const root = fixture(t), file = join(root, '.trellis/config.yaml');
  put(root, '.trellis/config.yaml', `# custom\n${tail}`);
  applyResourcePlan(resourcePlan(root, 'update'));
  assert.equal(readFileSync(file, 'utf8'), `# custom\n${expected}${configBlock}\n`);
  assert.equal(resourcePlan(root, 'update').changes.length, 0);
 }
});

test('legacy modified config without block is appended after a byte-exact backup', t => {
 const root = fixture(t), file = join(root, '.trellis/config.yaml');
 const original = Buffer.from('# custom\r\nsession_auto_commit: true\r\n\r\n# keep this comment');
 put(root, '.trellis/config.yaml', original);
 const plan = resourcePlan(root, 'update');
 assert.equal(rowOf(plan, '.trellis/config.yaml').state, 'User document — preserved');
 const blockRow = plan.report.rows.filter(row => row.path === '.trellis/config.yaml').at(-1);
 assert.equal(blockRow.state, 'Missing block — backup and restore');
 assert.equal(plan.manifest.templates['.trellis/config.yaml'].origin, 'preserved-project');
 assert.equal(plan.manifest.templates['.trellis/config.yaml'].sha256, digest(plan.changes.find(c => c.path === '.trellis/config.yaml').data));
 const backup = applyResourcePlan(plan);
 assert.deepEqual(readFileSync(join(root, backup, '.trellis/config.yaml')), original);
 assert.equal(readFileSync(file, 'utf8'), `${original}\r\n\r\n${configBlock}\n`);
 const after = manifestOf(root);
 assert.equal(after.templates['.trellis/config.yaml'].sha256, digest(readFileSync(file)));
 const next = resourcePlan(root, 'update');
 assert.equal(next.report.rows.filter(row => row.path === '.trellis/config.yaml').at(-1).state, 'Current block');
 assert.equal(applyResourcePlan(next), undefined);
});

for (const [name, text] of [
 ['repeated', `${configBlock}\n${configBlock}\n`],
 ['incomplete', '# pi-trellis:config-reference:start\n# no end\n'],
 ['stray', '# pi-trellis:config-reference:end\n'],
]) test(`${name} config markers are Update conflicts and Check errors`, t => {
 const root = fixture(t), file = join(root, '.trellis/config.yaml');
 put(root, '.trellis/config.yaml', text);
 const plan = resourcePlan(root, 'update');
 assert.ok(plan.report.conflicts.includes('.trellis/config.yaml'));
 assert.ok(!plan.changes.some(c => c.path === '.trellis/config.yaml'));
 assert.throws(() => applyResourcePlan(plan), /Modified managed files preserved/);
 assert.equal(readFileSync(file, 'utf8'), text);
 const item = collectDiagnostics({ cwd: root }).items.find(i => i.id === 'inventory:root-block');
 assert.equal(item.severity, 'error');
 assert.ok(item.evidence.some(line => line.includes('Malformed block — preserved: .trellis/config.yaml')));
});

test('package-default old config gets one safe template update and stays current without block changes', t => {
 const root = fixture(t), file = join(root, '.trellis/config.yaml');
 const old = '# old package defaults\nsession_auto_commit: true\n';
 put(root, '.trellis/config.yaml', old);
 const manifest = manifestOf(root);
 manifest.templates['.trellis/config.yaml'] = { origin: 'package-default', sha256: digest(old), source: defaultTemplates()['.trellis/config.yaml'].source };
 saveManifest(root, manifest);
 const plan = resourcePlan(root, 'update');
 assert.deepEqual(plan.changes.filter(c => c.path === '.trellis/config.yaml').map(c => [c.data.toString(), c.backup]), [[configTemplate, undefined]]);
 assert.deepEqual(plan.report.rows.filter(row => row.path === '.trellis/config.yaml').map(row => row.state), ['Safe template update']);
 applyResourcePlan(plan);
 const next = resourcePlan(root, 'update');
 assert.deepEqual(next.report.rows.filter(row => row.path === '.trellis/config.yaml').map(row => row.state), ['Current template']);
 assert.ok(!next.changes.some(c => c.path === '.trellis/config.yaml'));
 assert.equal(next.manifest.templates['.trellis/config.yaml'].origin, 'package-default');
 assert.equal(readFileSync(file, 'utf8'), configTemplate);
});

test('missing config is never created by the block pass', t => {
 for (const origin of ['package-default', 'preserved-project']) {
  const root = fixture(t), file = join(root, '.trellis/config.yaml');
  const manifest = manifestOf(root);
  manifest.templates['.trellis/config.yaml'] = { ...manifest.templates['.trellis/config.yaml'], origin, sha256: origin === 'preserved-project' ? digest('gone') : manifest.templates['.trellis/config.yaml'].sha256, source: origin === 'preserved-project' ? { kind: 'project-snapshot', revision: null } : manifest.templates['.trellis/config.yaml'].source };
  saveManifest(root, manifest); unlinkSync(file);
  const plan = resourcePlan(root, 'repair');
  if (origin === 'package-default') assert.equal(plan.changes.find(c => c.path === '.trellis/config.yaml')?.data.toString(), configTemplate);
  else assert.ok(!plan.changes.some(c => c.path === '.trellis/config.yaml'));
  const item = collectDiagnostics({ cwd: root }).items.find(i => i.id === 'inventory:root-block');
  assert.ok(!item.evidence.some(line => line.includes('.trellis/config.yaml')));
 }
});

test('menu status reviews config only when its bytes are a user document', async t => {
 const root = fixture(t);
 let title;
 const pi = { registerMessageRenderer: () => {}, registerCommand: (_name, command) => { pi.command = command; }, sendMessage: () => {} };
 registerInitCommand(pi, async () => {});
 const ctx = { cwd: root, hasUI: true, ui: { select: async value => { title = value; return undefined; }, notify: () => {} } };
 await pi.command.handler('', ctx);
 assert.doesNotMatch(title, /Trellis block out of date/);
 put(root, '.trellis/config.yaml', '# user config\n');
 await pi.command.handler('', ctx);
 assert.match(title, /Trellis block out of date: \.trellis\/config\.yaml/);
});
