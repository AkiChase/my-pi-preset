import './host-env.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync, lstatSync, existsSync, cpSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { copyRuntimeFixture } from './runtime-fixture.mjs';
import { inspect, plan, apply, validateUsername, usernameSlug, runtimeBaseline, verifyRuntime, digest } from '../lib/initialization/engine.ts';

export function fixture(t, initialized=false) {
 const root=initialized?copyRuntimeFixture(t,{user:'Dev'}):mkdtempSync(join(tmpdir(),'pi init space '));if(!initialized)t.after(()=>rmSync(root,{recursive:true,force:true}));
 const put=(p,value)=>{mkdirSync(dirname(join(root,p)),{recursive:true});writeFileSync(join(root,p),typeof value==='string'?value:JSON.stringify(value));};
 const snapshot=(directory=root)=>Object.fromEntries(readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name)).flatMap(e=>{const p=join(directory,e.name),rel=p.slice(root.length+1);return e.isDirectory()?[[rel,'directory'],...Object.entries(snapshot(p))]:[[rel,e.isSymbolicLink()?'symlink':`${lstatSync(p).mode&0o777}:${readFileSync(p).toString('base64')}`]];}));
 const run=(entry,args=[],key='test')=>spawnSync(process.env.TRELLIS_PYTHON||'python3',['-B',join(root,'.trellis/scripts',entry),...args],{cwd:root,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',TRELLIS_CONTEXT_ID:key},encoding:'utf8'});
 return {root,put,snapshot,run};
}

test('fresh inspect and complete plan are read-only; apply publishes exact release/default permissions and canonical task without binding/hooks/Git',t=>{
 const f=fixture(t),before=f.snapshot();assert.equal(inspect(f.root).state,'fresh');const p=plan(f.root,'李 小明');assert.deepEqual(f.snapshot(),before);assert.equal(p.operation,'initialize');assert.equal(apply(p).developer,'李 小明');
 const manifest=verifyRuntime(f.root);assert.equal(manifest.schemaVersion,4);assert.equal(manifest.runtimeReleaseId,runtimeBaseline().releaseId);assert.equal(Object.keys(manifest.files).length,Object.keys(runtimeBaseline().files).length+3);assert.equal(Object.keys(manifest.templates).length,7);
 assert.equal(Object.keys(manifest.skills).length,Object.keys(JSON.parse(readFileSync(new URL('../resources/skill-baseline.json',import.meta.url))).files).length);
 for(const [path,record] of Object.entries({...manifest.files,...manifest.templates,...manifest.skills})){assert.equal(digest(readFileSync(join(f.root,path))),record.sha256,path);assert.equal(lstatSync(join(f.root,path)).mode&0o777,0o644);assert.equal(Object.hasOwn(record,"mode"),false);}
 assert.ok(Object.values(manifest.templates).every(record=>record.origin==='package-default'));
 const task=JSON.parse(readFileSync(join(f.root,p.task,'task.json')));assert.equal(Object.keys(task).length,23);assert.equal(Object.hasOwn(task,'children'),false);assert.equal(task.status,'in_progress');assert.equal(task.creator,'李 小明');assert.equal(task.assignee,'李 小明');assert.equal(task.dev_type,'docs');assert.equal(task.priority,'P1');assert.deepEqual(task.relatedFiles,['.trellis/spec/']);
 assert.equal(existsSync(join(f.root,'.trellis/.runtime/sessions')),false);assert.ok(existsSync(join(f.root,'.pi/skills/trellis-start/SKILL.md')));assert.equal(existsSync(join(f.root,'.trellis/spec/frontend')),false);assert.equal(existsSync(join(f.root,'.trellis/spec/backend')),false);
 assert.match(readFileSync(join(f.root,'.trellis/config.yaml'),'utf8'),/session_auto_commit: false/);assert.doesNotMatch(readFileSync(join(f.root,'.trellis/config.yaml'),'utf8'),/^(?:hooks|packages|channel|codex|context_injection):/m);
 assert.ok(!Object.keys(f.snapshot()).some(p=>p.includes('__pycache__')||p.endsWith('.pyc')||p.includes('/current-task')));
 const ready=f.snapshot();assert.equal(plan(f.root,'李 小明'),undefined);assert.deepEqual(f.snapshot(),ready);assert.throws(()=>plan(f.root,'Other'),/conflict.*李 小明.*Other/);assert.deepEqual(f.snapshot(),ready);
});

test('supported clone preserves legacy workspace and creates join without rewriting runtime or user content; repeat no-op',t=>{
 const f=fixture(t);apply(plan(f.root,'Returning User'));rmSync(join(f.root,'.trellis/.developer'));f.put('.trellis/workspace/Returning User/journal-1.md','history\r\n');f.put('.trellis/workspace/Returning User/index.md','custom index');f.put('.trellis/config.yaml','custom config');f.put('.trellis/workflow.md','custom workflow');
 const before=f.snapshot(),p=plan(f.root,'Returning User');assert.equal(p.operation,'identity');assert.equal(p.workspaceReused,false);assert.match(p.task,/00-join-returning-user$/);assert.ok(p.actions.every(a=>['identity','task'].includes(a.kind)));apply(p);
 const after=f.snapshot();for(const [path,value] of Object.entries(before))if(path!=='.trellis/.runtime/init-operation.json')assert.equal(after[path],value,path);
 assert.equal(plan(f.root,'Returning User'),undefined);
 rmSync(join(f.root,'.trellis/.developer'));const reused=plan(f.root,'Returning User');assert.ok(reused.taskReused);apply(reused);
 rmSync(join(f.root,'.trellis/.developer'));mkdirSync(join(f.root,'.trellis/tasks/archive/2000-01'),{recursive:true});cpSync(join(f.root,p.task),join(f.root,'.trellis/tasks/archive/2000-01',p.task.split('/').at(-1)),{recursive:true});rmSync(join(f.root,p.task),{recursive:true});assert.equal(plan(f.root,'Returning User').taskReused,false);
});

test('unsafe/Unicode username validation and upstream-compatible slug do not slug identity',()=>{
 for(const name of ['',' ',' . ','..','a/b','a\\b','edge\n','x\u0000','x\u200d','a'.repeat(256)])assert.throws(()=>validateUsername(name));
 assert.equal(validateUsername('A B'),'A B');assert.equal(validateUsername('李 小明'),'李 小明');assert.equal(usernameSlug('École Ç'),'e-cole-c');assert.equal(usernameSlug('中文 名字'),'中文-名字');assert.equal(usernameSlug('😀'),'user');assert.equal(usernameSlug('A_B'),'a-b');
});

test('HOME and unknown/incompatible runtime are read-only; supported script hash drift prevents identity writes',t=>{
 assert.equal(inspect(homedir()).state,'conflict');const f=fixture(t);f.put('.trellis/scripts/task.py','unknown');const before=f.snapshot();assert.equal(inspect(f.root).state,'unsupported');assert.throws(()=>plan(f.root,'Dev'));assert.deepEqual(f.snapshot(),before);
 const g=fixture(t);apply(plan(g.root,'Dev'));rmSync(join(g.root,'.trellis/.developer'));g.put('.trellis/scripts/task.py','changed runtime');const drift=g.snapshot();assert.equal(inspect(g.root).state,'conflict');assert.throws(()=>plan(g.root,'Dev'));assert.deepEqual(g.snapshot(),drift);
});

test('duplicate managed blocks conflict, exact preexisting blocks preserve surrounding bytes',t=>{
 const f=fixture(t),block=readFileSync(new URL('../resources/templates/agents-block.md',import.meta.url));f.put('AGENTS.md',Buffer.concat([Buffer.from('prefix\r\n'),block,Buffer.from('suffix\r\n')]).toString());const original=readFileSync(join(f.root,'AGENTS.md'));apply(plan(f.root,'Dev'));assert.deepEqual(readFileSync(join(f.root,'AGENTS.md')),original);
 const g=fixture(t);g.put('AGENTS.md',block.toString()+block.toString());const before=g.snapshot();assert.throws(()=>plan(g.root,'Dev'),/repeated/);assert.deepEqual(g.snapshot(),before);
});
