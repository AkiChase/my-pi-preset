import './host-env.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { __internals } from '../index.ts';

const { renderOverview } = __internals;
function fixture(t) {
 const root=realpathSync(mkdtempSync(join(tmpdir(),'pi protocol space ')));t.after(()=>rmSync(root,{recursive:true,force:true}));
 return root;
}
const managementLines=text=>text.split('\n').filter(l=>/^(Worktree management|Session switching|Dispatch\/stop|Before the first worktree)/.test(l));

test('main overview offers checkout-local worktree guidance and a readable bundled protocol path',t=>{
 const root=fixture(t);mkdirSync(join(root,'.trellis/scripts'),{recursive:true});writeFileSync(join(root,'.trellis/scripts/worktree.py'),'# deployed');
 const text=renderOverview(root,'key',{});
 assert.match(text,/Before the first worktree operation, read protocol: .*protocol\/worktree-execution.md/);
 const protocol=/read protocol: (.*)$/m.exec(text)[1];assert.ok(existsSync(protocol),protocol);const body=readFileSync(protocol,'utf8');assert.match(body,/^# 检出目录本地工作树执行/);assert.match(body,/trellis_worktree_enter/);assert.match(body,/sourceRoot/);assert.doesNotMatch(body,/托管 worktree|sourceRoot ≠ executionRoot|worktree\.py prepare|--task \.trellis\/tasks/);
 assert.equal(managementLines(text).length,4);assert.match(text,/Worktree management: python3 \.trellis\/scripts\/worktree\.py/);assert.match(text,/Session switching: \/cd <dir>/);assert.match(text,/isolation off/);assert.ok(!text.includes('--task <task>'));
 const missing=renderOverview(root,'key',{},undefined,join(root,'missing protocol.md'));assert.match(missing,/protocol missing/);assert.doesNotMatch(missing,/automatically install/);
 rmSync(join(root,'.trellis/scripts/worktree.py'));assert.match(renderOverview(root,'key',{}),/Worktree CLI not deployed .*explicit install\/update required/);
});

test('role overview carries execution-role reading rules without worktree management or protocol lines',t=>{
 const root=fixture(t),target=join(root,'target');
 for(const role of ['trellis-implement','trellis-check']){
  const child=renderOverview(root,'child',{},role);
  assert.match(child,new RegExp(`Task execution role: ${role}`));assert.equal(managementLines(child).length,0);assert.doesNotMatch(child,/read protocol:/);
  assert.match(child,new RegExp(`Project root \\(materials/CLI and product code\\): ${root}\\n`));assert.ok(!child.includes('Execution root'));
  assert.match(child,/fully read current-checkout task artifacts, workflow, role JSONL and selected references/);
  assert.match(child,/paginate truncated reads/);assert.match(child,/not a complete-injection\/read proof/);
 }
});
