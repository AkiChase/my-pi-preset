import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { apply, plan } from '../lib/initialization/engine.ts';
import { registerDispatchTool } from '../lib/subagent-rpc.ts';
import { listSourceExecutions, sourceExecutionDir, sourceExecutionFile } from '../lib/source-executions.ts';
import { queryWorktree } from '../lib/worktree-query.ts';
import { parseDispatchFacts } from '../lib/task-context.ts';
import { mockPython } from './runtime-fixture.mjs';

const TASK='.trellis/tasks/test';
const settings=JSON.stringify({extensions:[new URL('../../trellis.ts',import.meta.url).pathname]});
const deadPid=()=>spawnSync(process.execPath,['-e','0']).pid;
function awaitImportTmp(){const root=mkdtempSync(join(tmpdir(),'pi-dispatch-'));execFileSync('git',['-C',root,'init','-q']);return root;}
function project(t){
 const root=realpathSync(awaitImportTmp());t.after(()=>rmSync(root,{recursive:true,force:true}));
 const put=(path,data)=>{mkdirSync(join(root,path,'..'),{recursive:true});writeFileSync(join(root,path),data);};
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 put('.gitignore','/.trellis/.runtime/\n/.pi/\n/.worktree/\n');put('code.txt','base');apply(plan(root,'Fixture'));
 put('.trellis/spec/spec.md','spec');put('.pi/settings.json',settings);
 put(TASK+'/task.json','{"status":"in_progress"}');put(TASK+'/prd.md','requirements');
 for(const role of ['implement','check'])put(TASK+'/'+role+'.jsonl','{"file":".trellis/spec/spec.md"}');
 for(const role of ['implement','check','research'])put('.pi/agents/trellis-'+role+'.md',`---\nname: trellis-${role}\ntools: read, write, edit, bash, find, grep\nextensions: true\nisolation: off\n---\nRole\n`);
 git('add','.');git('add','-f','.pi');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
 const handlers=new Map(),events=new Map(),tools=new Map(),replies=[];
 const bus={on:(name,handler)=>{if(!events.has(name))events.set(name,new Set());events.get(name).add(handler);return()=>events.get(name).delete(handler);},emit:(name,data)=>{for(const handler of [...(events.get(name)||[])])handler(data);}};
 const pi={events:bus,on:(name,fn)=>handlers.set(name,fn),registerTool:tool=>tools.set(tool.name,tool)};
 let active=TASK,seq=0,spawnFailure;
 registerDispatchTool(pi,async()=>active);
 bus.on('subagents:rpc:ping',({requestId})=>bus.emit('subagents:rpc:ping:reply:'+requestId,{success:true,data:{version:3}}));
 bus.on('subagents:rpc:spawn',params=>{replies.push(params);bus.emit('subagents:rpc:spawn:reply:'+params.requestId,spawnFailure?{success:false,error:spawnFailure}:{success:true,data:{agent_id:'agent-'+(++seq)}});});
 const call=(input,cwd=root)=>tools.get('trellis_dispatch').execute('tool',{action:'dispatch',agent:'null',task:'default',prompt:'null',model:input.action==='stop'?'null':'default',...input},undefined,undefined,{cwd});
 const dispatch=(agent='trellis-implement',cwd=root)=>call({agent,prompt:'work'},cwd);
 const common=git('rev-parse','--git-common-dir');const repositoryIdentity=common.startsWith('/')?common:join(root,common);
 const identity=(cwd=root)=>({sourceRoot:cwd,repositoryIdentity,taskDir:TASK});
 const records=(cwd=root)=>listSourceExecutions(identity(cwd)).map(({record})=>record);
 return {root,put,git,handlers,bus,replies,call,dispatch,records,identity,setActive:value=>{active=value;},failSpawn:error=>{spawnFailure=error;}};
}

test('dispatch uses current checkout, concurrent roles and terminal evidence',async t=>{
 const f=project(t);f.put(TASK+'/prd.md','uncommitted local material');
 const first=await f.dispatch();assert.equal(first.details.cwd,f.root);assert.deepEqual(f.replies[0].options,{cwd:f.root,isolation:'off'});
 const facts=parseDispatchFacts(f.replies[0].prompt);assert.equal(facts.sourceRoot,f.root);assert.equal(facts.executionRoot,f.root);assert.equal(facts.requirementsFingerprint.length,64);
 assert.doesNotMatch(f.replies[0].prompt,/uncommitted local material|spec\.md|raw SHA-256/);assert.match(f.replies[0].prompt,/Shared directory:/);
 const check=await f.dispatch('trellis-check');assert.match(check.content[0].text,/Also running for this task: trellis-implement \(agent-1\)/);assert.equal(f.records().length,2);
 f.bus.emit('subagents:completed',{id:first.details.agentId});assert.deepEqual(f.records().map(r=>r.agentId),['agent-2']);
 f.bus.emit('subagents:failed',{id:check.details.agentId});assert.deepEqual(f.records(),[]);
});

test('linked worktree dispatches without binding and keeps its own task/runtime materials',async t=>{
 const f=project(t),target=join(f.root,'.worktree/linked');f.git('worktree','add','-b','linked',target,'HEAD');
 f.put(TASK+'/prd.md','main-only');const putTarget=(path,data)=>{mkdirSync(join(target,path,'..'),{recursive:true});writeFileSync(join(target,path),data);};
 putTarget('.pi/settings.json',settings);putTarget(TASK+'/prd.md','linked-only');putTarget(TASK+'/task.json','{"status":"in_progress"}');
 const result=await f.dispatch('trellis-implement',target);assert.equal(result.details.cwd,target);assert.equal(f.replies[0].options.cwd,target);
 assert.equal(f.records(target).length,1);assert.deepEqual(f.records(),[]);assert.match(result.content[0].text,/Directory: /);
 assert.equal((await queryWorktree(target,TASK,false,undefined,false,'implement')).source.root,target);
 f.bus.emit('subagents:completed',{id:result.details.agentId});assert.deepEqual(f.records(target),[]);
});

test('default task, explicit models and multiline prompt survive dispatch',async t=>{
 const f=project(t);f.put('.pi/agents/trellis-implement.md','---\nname: trellis-implement\ntools: read, write, edit, bash, find, grep\nextensions: true\nisolation: off\nmodel: offline/pinned\n---\n');
 for(const model of ['offline/other','sonnet','default','null']){
  const result=await f.call({agent:'trellis-implement',prompt:'First line\n\tSecond line',model});
  assert.deepEqual(f.replies.at(-1).options,{cwd:f.root,isolation:'off',...(['default','null'].includes(model)?{}:{model})});
  assert.match(f.replies.at(-1).prompt,/First line\n\tSecond line/);f.bus.emit('subagents:completed',{id:result.details.agentId});
 }
});

test('stop retains leases until terminal evidence and shutdown releases owned records',async t=>{
 const f=project(t);const first=await f.dispatch();let stopped;
 f.bus.on('subagents:rpc:stop',params=>{stopped=params;f.bus.emit('subagents:rpc:stop:reply:'+params.requestId,{success:true});});
 const result=await f.call({action:'stop'});assert.equal(stopped.agentId,'agent-1');assert.deepEqual(result.details.agentIds,['agent-1']);assert.equal(f.records()[0].state,'running');
 f.bus.emit('subagents:completed',{id:first.details.agentId});assert.deepEqual(f.records(),[]);
 await f.dispatch();f.handlers.get('session_shutdown')();assert.deepEqual(f.records(),[]);await assert.rejects(f.dispatch(),/shut down/);
});

test('early terminal, ambiguous spawn and shutdown during spawn cannot leave live leases',async t=>{
 for(const mode of ['early','ambiguous','shutdown']){
  const f=project(t);
  if(mode==='early'){f.bus.on('subagents:rpc:spawn',()=>f.bus.emit('subagents:completed',{id:'agent-1'}));await f.dispatch();assert.deepEqual(f.records(),[]);}
  if(mode==='ambiguous'){f.failSpawn('ambiguous spawn');await assert.rejects(f.dispatch(),/ambiguous/);assert.equal(f.records()[0].state,'unknown');f.handlers.get('session_shutdown')();assert.deepEqual(f.records(),[]);}
  if(mode==='shutdown'){f.bus.on('subagents:rpc:spawn',()=>f.handlers.get('session_shutdown')());await assert.rejects(f.dispatch(),/shut down during spawn/);assert.deepEqual(f.records(),[]);}
 }
});

test('role/status drift and missing adapter reject before spawn',async t=>{
 const f=project(t);f.put(TASK+'/task.json','{"status":"planning"}');await assert.rejects(f.dispatch(),/in_progress/);assert.equal(f.replies.length,0);
 f.put(TASK+'/task.json','{"status":"in_progress"}');f.put('.pi/settings.json','{}');await assert.rejects(f.dispatch(),/Persist/);assert.equal(f.replies.length,0);
 f.put('.pi/settings.json',settings);f.bus.on('subagents:rpc:ping',()=>f.put(TASK+'/task.json','{"status":"completed"}'));await assert.rejects(f.dispatch(),/in_progress/);assert.deepEqual(f.records(),[]);
});

test('material drift after first query refuses spawn without a lease',async t=>{
 const f=project(t);let count=0;
 mockPython(t,f.root,args=>{if(!args.includes('--role'))return;const stdout=execFileSync(process.env.TRELLIS_PYTHON||'python3',args,{cwd:f.root,encoding:'utf8'});if(++count===1)f.put(TASK+'/prd.md','CHANGED');return {stdout};});
 await assert.rejects(f.dispatch(),/changed during prompt rendering/);assert.equal(f.replies.length,0);assert.deepEqual(f.records(),[]);
});

test('stale records are pruned while live foreign owners remain visible',async t=>{
 const f=project(t);const base={...f.identity(),version:1,mode:'source',role:'trellis-implement',state:'running',createdAt:new Date().toISOString(),agentId:'foreign'};
 const put=record=>{mkdirSync(sourceExecutionDir(record),{recursive:true});writeFileSync(sourceExecutionFile(record),JSON.stringify(record));};
 put({...base,requestId:'00000000-0000-4000-8000-000000000001',ownerPid:deadPid(),ownerToken:'gone'});
 put({...base,requestId:'00000000-0000-4000-8000-000000000002',ownerPid:process.ppid,ownerToken:'foreign-live'});
 const result=await f.dispatch();assert.match(result.content[0].text,/Also running for this task: trellis-implement \(foreign\)/);assert.deepEqual(f.records().map(r=>r.agentId).sort(),['agent-1','foreign']);
 f.bus.emit('subagents:completed',{id:'agent-1'});assert.deepEqual(f.records().map(r=>r.agentId),['foreign']);
});

test('research accepts planning and all roles may share one task',async t=>{
 const f=project(t);f.put(TASK+'/task.json','{"status":"planning"}');f.setActive(undefined);await assert.rejects(f.dispatch('trellis-research'),/No task selected/);
 const results=[];for(const role of ['trellis-research','trellis-research'])results.push(await f.call({task:TASK,agent:role,prompt:'scoped work'}));
 f.put(TASK+'/task.json','{"status":"in_progress"}');for(const role of ['trellis-implement','trellis-check'])results.push(await f.call({task:TASK,agent:role,prompt:'scoped work'}));
 assert.deepEqual(results.map(r=>r.details.agentId),['agent-1','agent-2','agent-3','agent-4']);assert.equal(f.records().length,4);
 assert.match(results[3].content[0].text,/Also running for this task: (?=.*trellis-research \(agent-1\))(?=.*trellis-research \(agent-2\))(?=.*trellis-implement \(agent-3\))/);
 const stopped=[];f.bus.on('subagents:rpc:stop',({requestId,agentId})=>{stopped.push(agentId);f.bus.emit('subagents:rpc:stop:reply:'+requestId,{success:true});});
 await f.call({action:'stop',task:TASK});assert.deepEqual(stopped.sort(),['agent-1','agent-2','agent-3','agent-4']);assert.equal(f.records().length,4);
});

test('runtime manifest mismatch rejects before provider ping or spawn',async t=>{
 const f=project(t);let ping=0;f.bus.on('subagents:rpc:ping',()=>ping++);const file=join(f.root,'.trellis/.pi-trellis.json'),original=readFileSync(file);const changed=JSON.parse(original);changed.runtimeReleaseId='pi-trellis-runtime-v1-'+'f'.repeat(64);writeFileSync(file,JSON.stringify(changed));
 await assert.rejects(f.dispatch(),/Unsupported project runtime release/);assert.equal(ping,0);assert.equal(f.replies.length,0);writeFileSync(file,original);
});
