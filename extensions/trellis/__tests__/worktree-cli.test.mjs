import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { copyRuntimeFixture } from './runtime-fixture.mjs';

const python=process.env.TRELLIS_PYTHON||'python3';
const run=(root,script,args=[],env={})=>spawnSync(python,['-B',join(root,'.trellis/scripts',script),...args],{cwd:root,encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',TRELLIS_DEVELOPER:'Fixture',...env}});
function fixture(t){
 const root=copyRuntimeFixture(t,{git:true});
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
 return {root,git};
}
function put(root,path,data){mkdirSync(join(root,path,'..'),{recursive:true});writeFileSync(join(root,path),data);}

test('linked checkout runs task.py and get_context.py locally without binding',t=>{
 const f=fixture(t),target=join(f.root,'.worktree/linked');f.git('worktree','add','-b','linked',target,'HEAD');
 const created=run(target,'task.py',['create','Linked task','--description','local task','--slug','linked-task','--no-start']);
 assert.equal(created.status,0,created.stderr);assert.ok(existsSync(join(target,'.trellis/tasks')));assert.equal(existsSync(join(f.root,'.trellis/.runtime/pi-trellis/binding.json')),false);
 const context=run(target,'get_context.py',['--mode','default','--json']);assert.equal(context.status,0,context.stderr);assert.equal(JSON.parse(context.stdout).developer,'Fixture');
 const native=spawnSync(python,['-B',new URL('../runtime/query-worktree.py',import.meta.url).pathname,'--cwd',target],{encoding:'utf8'});assert.equal(native.status,0,native.stderr);assert.equal(JSON.parse(native.stdout).source.root,target);
});

test('cleanup-legacy previews then removes only runtime records and preserves Git worktrees',t=>{
 const f=fixture(t),target=join(f.root,'.worktree/keep');f.git('worktree','add','-b','keep',target,'HEAD');
 put(f.root,'.trellis/.runtime/worktree-marker.json','{}');put(f.root,'.trellis/.runtime/pi-trellis/binding.json','{}');put(f.root,'.trellis/.runtime/pi-trellis/bindings/one.json','{}');put(f.root,'.trellis/.runtime/pi-trellis/executions/id/two.json','{}');put(f.root,'.trellis/.runtime/pi-trellis/source-executions/keep.json','{}');put(f.root,'.trellis/.runtime/sessions/keep.json','{}');
 const before=f.git('worktree','list','--porcelain'),branch=f.git('rev-parse','keep');
 const preview=run(f.root,'worktree.py',['cleanup-legacy','--json']);assert.equal(preview.status,0,preview.stderr);const plan=JSON.parse(preview.stdout);assert.equal(plan.preview,true);assert.equal(plan.paths.length,4);assert.ok(existsSync(join(f.root,'.trellis/.runtime/pi-trellis/bindings/one.json')));
 const confirmed=run(f.root,'worktree.py',['cleanup-legacy','--confirm','--json']);assert.equal(confirmed.status,0,confirmed.stderr);assert.equal(JSON.parse(confirmed.stdout).preview,false);
 for(const path of ['worktree-marker.json','pi-trellis/binding.json','pi-trellis/bindings','pi-trellis/executions'])assert.equal(existsSync(join(f.root,'.trellis/.runtime',path)),false,path);
 assert.ok(existsSync(join(f.root,'.trellis/.runtime/pi-trellis/source-executions/keep.json')));assert.ok(existsSync(join(f.root,'.trellis/.runtime/sessions/keep.json')));assert.ok(existsSync(target));assert.equal(f.git('worktree','list','--porcelain'),before);assert.equal(f.git('rev-parse','keep'),branch);
});

test('cleanup-legacy refuses symlinked legacy records without deleting target data',t=>{
 const f=fixture(t),outside=join(f.root,'outside.json');writeFileSync(outside,'preserve');mkdirSync(join(f.root,'.trellis/.runtime/pi-trellis'),{recursive:true});
 symlinkSync(outside,join(f.root,'.trellis/.runtime/worktree-marker.json'));
 const result=run(f.root,'worktree.py',['cleanup-legacy','--confirm']);assert.notEqual(result.status,0);assert.match(result.stderr,/symlink|external/);assert.equal(readFileSync(outside,'utf8'),'preserve');
});
