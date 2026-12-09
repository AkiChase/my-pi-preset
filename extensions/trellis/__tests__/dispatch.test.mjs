import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { cp, rm } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, after } from 'node:test';
import { canonicalPath } from '../lib/config.ts';
import { manageWorktree } from './worktree-fixture.mjs';
import { registerDispatchTool } from '../lib/subagent-rpc.ts';
import { listExecutions } from '../lib/executions.ts';
import { apply, plan } from '../lib/initialization/engine.ts';
import { listSourceExecutions, sourceExecutionDir, sourceExecutionFile } from '../lib/source-executions.ts';
import { readBinding } from '../lib/bindings.ts';
import { queryWorktree } from '../lib/worktree-query.ts';
import { mockPython, rehomeOperationRecord } from './runtime-fixture.mjs';
import { parseDispatchFacts } from '../lib/task-context.ts';

// Build the initialized Git/Trellis project once and copy it per case.
// Cases run serially; the root test runner owns file-level concurrency.
// Keep the scoped cwd and mock routing so each case owns its project state.
const cases=[];
const test=(name,fn)=>cases.push({name,fn});
const cwdScope=new AsyncLocalStorage();
const realCwd=process.cwd, originalCwd=process.cwd();
const neutralCwd=canonicalPath(mkdtempSync(join(tmpdir(),'pi-dispatch-cwd-')));
process.chdir(neutralCwd);
process.cwd=function cwd(){return cwdScope.getStore()?.cwd ?? realCwd.call(process);};
const templates={};
after(()=>{process.cwd=realCwd;process.chdir(originalCwd);rmSync(neutralCwd,{recursive:true,force:true});for(const root of Object.values(templates))rmSync(root,{recursive:true,force:true});});
const extensionSettings=JSON.stringify({extensions:[new URL('../../trellis.ts',import.meta.url).pathname]});
const TASK='.trellis/tasks/test';
// Files that record the absolute project root: the completed initialization
// record and, for a created worktree, the binding/marker records and Git's
// worktree links. Each copy rewrites them exactly as the real flow would have.
function rebase(from,to) {
 const bindings=join(to,'.trellis/.runtime/pi-trellis/bindings');
 const files=['.trellis/.runtime/init-operation.json','.git/worktrees/test/gitdir','.worktree/test/.git','.worktree/test/.trellis/.runtime/pi-trellis/binding.json'].map(path=>join(to,path));
 if(existsSync(bindings))files.push(...readdirSync(bindings).map(name=>join(bindings,name)));
 const escape=path=>JSON.stringify(path).slice(1,-1);
 for(const file of files)if(existsSync(file))writeFileSync(file,readFileSync(file,'utf8').replaceAll(escape(from),escape(to)));
 // Completed operation integrity covers the original plan shape, including its canonical root.
 rehomeOperationRecord(from,to);
}
async function copyProject(from) {
 const root=canonicalPath(mkdtempSync(join(tmpdir(),'pi-dispatch-')));
 await cp(from,root,{recursive:true});rebase(from,root);return root;
}
function sourceTemplate() {
 if(templates.source)return templates.source;
 const root=canonicalPath(mkdtempSync(join(tmpdir(),'pi-dispatch-template-')));templates.source=root;
 const put=(path,data)=>{mkdirSync(join(root,path,'..'),{recursive:true});writeFileSync(join(root,path),data);};
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 git('init','-q');put('.gitignore','/.worktree/\n/.trellis/.runtime/\n/.pi/\n');put('code.txt','base');
 apply(plan(root,'Fixture'));put('.trellis/spec/spec.md','BASE target spec');
 git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
 put('.pi/settings.json',extensionSettings);
 put(TASK+'/task.json','{"status":"in_progress"}');put(TASK+'/prd.md','Task requirements');
 for(const role of ['implement','check'])put(TASK+'/'+role+'.jsonl','{"file":".trellis/spec/spec.md"}');
 for(const role of ['implement','check','research'])put('.pi/agents/trellis-'+role+'.md',`---\nname: trellis-${role}\ntools: read, write, edit, bash, find, grep\nextensions: true\nisolation: off\n---\nRole\n`);
 return root;
}
// A real native create + prepare performed once (the first case below still
// exercises create -> not-ready rejection -> prepare per case).
let readyTemplate;
function preparedTemplate() {
 return readyTemplate??=(async()=>{
  const root=await copyProject(sourceTemplate());templates.ready=root;
  const created=await manageWorktree({cwd:root,task:TASK,action:'create',confirm:true});
  mkdirSync(join(created.binding.worktreePath,'.pi'),{recursive:true});writeFileSync(join(created.binding.worktreePath,'.pi/settings.json'),extensionSettings);
  await manageWorktree({cwd:root,task:TASK,action:'prepare',confirm:true});
  return root;
 })();
}

async function fixture(t) {
 const scope=cwdScope.getStore();if(!scope)throw Error('dispatch fixture requires a cwd scope');
 return project(t,scope,await copyProject(sourceTemplate()));
}
/** Source project with a ready (created and prepared) managed worktree; `prepared` mirrors the created binding. */
async function readyFixture(t) {
 const scope=cwdScope.getStore();if(!scope)throw Error('dispatch fixture requires a cwd scope');
 const f=project(t,scope,await copyProject(await preparedTemplate()));
 const binding=readBinding(f.root,f.task);assert.equal(binding.preparationState,'ready');assert.equal(binding.sourceRoot,f.root);
 return Object.assign(f,{prepared:{binding}});
}
const queryTemplates=new Map();
// RPC/state and CLI setup tests use captured native facts. Files, locks,
// snapshots, status and management commands remain real; tests of query drift
// and source authority never use this helper.
async function stateFixture(t, managed=true, { liveMaterials=false }={}) {
 const template=managed?await preparedTemplate():sourceTemplate();
 const f=managed?await readyFixture(t):await fixture(t);
 const capture=async(task,role)=>{
  const key=`${managed}:${task??''}:${role??''}`;
  if(!queryTemplates.has(key))queryTemplates.set(key,JSON.stringify(await queryWorktree(template,task,false,undefined,false,role)));
  const escape=path=>JSON.stringify(path).slice(1,-1);
  return queryTemplates.get(key).replaceAll(escape(template),escape(f.root));
 };
 const plain=await capture(), selected=await capture(TASK);
 const roles={};for(const role of ['implement','check'])roles[role]=liveMaterials
  ? JSON.stringify(await queryWorktree(f.root,TASK,false,undefined,false,role))
  : await capture(TASK,role);
 let queries=0;
 mockPython(t,f.root,args=>{
  if(!args.some(arg=>arg.endsWith('/query-worktree.py')))return;
  queries++;
  const role=args.includes('--role')?args[args.indexOf('--role')+1]:undefined;
  const task=args.includes('--task')?args[args.indexOf('--task')+1]:undefined;
  assert.ok(task===undefined||task===TASK,'state fixture cannot simulate another task');
  assert.ok(role===undefined||Object.hasOwn(roles,role),'unexpected material role');
  return {stdout:role?roles[role]:task?selected:plain};
 });
 t.after(()=>assert.ok(queries>0,'state test must exercise the query boundary'));
 return f;
}

function project(t,scope,root) {
 scope.cwd=root;t.after(()=>rm(root,{recursive:true,force:true}));
 const put=(path,data)=>{mkdirSync(join(root,path,'..'),{recursive:true});writeFileSync(join(root,path),data);};
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const task=TASK;
 const chdir=path=>{scope.cwd=path;};
 const run=async(extra={})=>{const result=await manageWorktree({cwd:root,task,action:'create',confirm:true,...extra});if((extra.action??'create')==='create'&&result.binding){mkdirSync(join(result.binding.worktreePath,'.pi'),{recursive:true});writeFileSync(join(result.binding.worktreePath,'.pi/settings.json'),extensionSettings);}return result;};
 const handlers=new Map(), events=new Map(), tools=new Map();
 const bus={on:(name,handler)=>{if(!events.has(name))events.set(name,new Set());events.get(name).add(handler);return()=>events.get(name).delete(handler);},emit:(name,data)=>{for(const handler of [...(events.get(name)||[])])handler(data);}};
 const pi={events:bus,on:(name,fn)=>handlers.set(name,fn),registerTool:tool=>tools.set(tool.name,tool)};
 let active=task;
 registerDispatchTool(pi,async()=>active);
 const replies=[];
 bus.on('subagents:rpc:ping',({requestId})=>bus.emit('subagents:rpc:ping:reply:'+requestId,{success:true,data:{version:3}}));
 let seq=0, spawnFailure;
 bus.on('subagents:rpc:spawn',params=>{replies.push(params);bus.emit('subagents:rpc:spawn:reply:'+params.requestId,spawnFailure ? {success:false,error:spawnFailure} : {success:true,data:{agent_id:'agent-'+(++seq)}});});
 const call=input=>tools.get('trellis_dispatch').execute('tool',{action:'dispatch',agent:'null',task:'default',prompt:'null',model:input.action==='stop'?'null':'default',...input},undefined,undefined,{cwd:root});
 const dispatch=(agent='trellis-implement')=>call({agent,prompt:'work'});
 return {root,task,put,run,dispatch,call,bus,replies,handlers,git,chdir,setActive:value=>{active=value;},failSpawn:error=>{spawnFailure=error;}};
}

const managedRecords=binding=>listExecutions(binding).map(({record})=>record);
// A pid that has certainly exited: a finished child process.
const deadPid=()=>spawnSync(process.execPath,['-e','0']).pid;

test('shared and managed dispatch forward explicit models but omit default overrides',async t=>{
 for(const managed of [false,true]) await t.test(managed?'managed':'shared',async child=>{
  const f=await stateFixture(child,managed);
  f.put('.pi/agents/trellis-implement.md','---\nname: trellis-implement\ntools: read, write, edit, bash, find, grep\nextensions: true\nisolation: off\nmodel: offline/pinned\n---\nRole\n');
  const cwd=managed?f.prepared.binding.worktreePath:f.root;
  for(const model of ['offline/other','sonnet','default','null']) {
   const result=await f.call({agent:'trellis-implement',prompt:'work',model});
   const options=f.replies.at(-1).options;
   assert.deepEqual(options,{cwd,isolation:'off',...(['default','null'].includes(model)?{}:{model})});
   assert.equal(parseDispatchFacts(f.replies.at(-1).prompt).executionRoot,cwd);
   f.bus.emit('subagents:completed',{id:result.details.agentId});
  }
 });
});

test('dispatch requires ready, uses target cwd/off, returns real id and prevents same-dir overlap',async t=>{
 const f=await fixture(t);const c=await f.run();
 await assert.rejects(f.dispatch(),/ready worktree/);await f.run({action:'prepare'});
 const first=await f.dispatch();assert.equal(first.details.agentId,'agent-1');
 assert.equal(f.replies[0].options.cwd,c.binding.worktreePath);assert.equal(f.replies[0].options.isolation,'off');
 const authority=JSON.parse(f.replies[0].prompt.split('\n')[3].slice('Trellis authority: '.length));assert.deepEqual(Object.keys(authority),['sourceRoot','executionRoot','requirementsFingerprint']);assert.equal(parseDispatchFacts(f.replies[0].prompt).executionRoot,f.replies[0].options.cwd);assert.doesNotMatch(f.replies[0].prompt,/spec\.md|raw SHA-256|source label|bytes/);
 assert.match(f.replies[0].prompt,/Review base:/);assert.doesNotMatch(f.replies[0].prompt,/BASE target spec|trellis-hook-injected/);assert.match(f.replies[0].prompt,/Source authority contract/);
 assert.doesNotMatch(first.content[0].text,/Also running/);
 const second=await f.dispatch('trellis-check');assert.equal(second.details.agentId,'agent-2');
 assert.match(second.content[0].text,/Also running for this task: trellis-implement \(agent-1\)\. Coordinate file scope/);assert.equal(managedRecords(c.binding).length,2);
 f.bus.emit('subagents:completed',{id:'agent-1'});assert.deepEqual(managedRecords(c.binding).map(r=>r.agentId),['agent-2']);
 f.bus.emit('subagents:failed',{id:'agent-2',error:'cancelled'});assert.deepEqual(managedRecords(c.binding),[]);
});

test('early completed event before RPC reply cannot leave a stale running lease',async t=>{
 const f=await stateFixture(t),c=f.prepared;
 f.bus.on('subagents:rpc:spawn',()=>f.bus.emit('subagents:completed',{id:'agent-1'}));
 await f.dispatch();assert.deepEqual(managedRecords(c.binding),[]);
});

test('terminal check event releases directory without snapshot or acceptance claims',async t=>{
 const f=await stateFixture(t,true,{liveMaterials:true}),c=f.prepared;
 await f.dispatch('trellis-check');const [record]=managedRecords(c.binding);assert.equal(record.state,'running');assert.equal('finalSnapshot' in record,false);assert.equal('targetFingerprint' in record,false);
 f.bus.emit('subagents:completed',{id:'agent-1'});assert.deepEqual(managedRecords(c.binding),[]);
 writeFileSync(join(c.binding.worktreePath,'code.txt'),'manual change');
 const status=await f.run({action:'status'});assert.match(status.note,/Execution: none\.$/);assert.doesNotMatch(status.note,/snapshot|stale|current/);
});

test('shutdown releases leases of the children it stops and rejects later calls',async t=>{
 const f=await stateFixture(t),c=f.prepared;
 await f.dispatch();f.handlers.get('session_shutdown')();
 assert.deepEqual(managedRecords(c.binding),[]);
 await assert.rejects(f.dispatch(),/shut down/);
});

test('target pointer is not authoritative; incompatible custom role still rejects without spawn',async t=>{
 const f=await stateFixture(t),c=f.prepared;
 f.put('.pi/agents/trellis-implement.md','---\nname: trellis-implement\nisolation: worktree\n---\n');
 await assert.rejects(f.dispatch(),/conflicts/);assert.equal(f.replies.length,0);
 f.put('.pi/agents/trellis-implement.md','---\nname: trellis-implement\ntools: read, write, edit, bash, find, grep\nextensions: true\nisolation: off\n---\nRole\n');
 mkdirSync(join(c.binding.worktreePath,'.trellis/.runtime/sessions'),{recursive:true});
 writeFileSync(join(c.binding.worktreePath,'.trellis/.runtime/sessions',c.binding.contextId+'.json'),'broken target pointer');
 await f.dispatch();assert.equal(f.replies.length,1);
});


test('dispatch with default task works; stop requires null agent/prompt and waits for terminal evidence',async t=>{
 const f=await stateFixture(t),c=f.prepared;
 const first=await f.call({action:'dispatch',task:'default',agent:'trellis-implement',prompt:'default task'});assert.equal(first.details.agentId,'agent-1');
 let stopped;
 f.bus.on('subagents:rpc:stop',params=>{stopped=params;f.bus.emit('subagents:rpc:stop:reply:'+params.requestId,{success:true});});
 for(const input of [{action:'stop',agent:'trellis-implement'},{action:'stop',prompt:'ignored prose'},{action:'stop',agent:'default'},{action:'stop',prompt:'default'},{action:'stop',agent:''},{action:'stop',prompt:''}]){
  stopped=undefined;await assert.rejects(f.call(input),/does not apply to stop|is empty/);assert.equal(stopped,undefined);assert.equal(managedRecords(c.binding)[0].state,'running');
 }
 const result=await f.call({action:'stop',task:'null'});assert.equal(stopped.agentId,'agent-1');assert.deepEqual(result.details.agentIds,['agent-1']);assert.equal(managedRecords(c.binding)[0].state,'running');
 f.bus.emit('subagents:completed',{id:'agent-1'});assert.deepEqual(managedRecords(c.binding),[]);
 for(const input of [{agent:'trellis-implement',prompt:''},{agent:'trellis-implement',prompt:'   '},{action:'invalid'},{task:' ',agent:'trellis-implement',prompt:'work'},{agent:''}])await assert.rejects(f.call(input));
});

test('host rechecks selected source role after ping; invalid source spawns zero',async t=>{
 const f=await readyFixture(t),c=f.prepared;
 f.bus.on('subagents:rpc:ping',()=>f.put(f.task+'/implement.jsonl','{"file":"missing-source"}'));
 await assert.rejects(f.dispatch(),/source|missing-source/);assert.equal(f.replies.length,0);assert.deepEqual(managedRecords(c.binding),[]);
});

test('failed/unknown provider stop retains lease; source task and actual host cwd/config remain required',async t=>{
 const f=await stateFixture(t),c=f.prepared;
 await assert.rejects(f.call({action:'stop'}),/No known agent id/);
 f.put('.pi/settings.json','{}');await assert.rejects(f.dispatch(),/Persist/);assert.equal(f.replies.length,0);
 f.put('.pi/settings.json',JSON.stringify({extensions:[new URL('../../trellis.ts',import.meta.url).pathname]}));
 f.put(f.task+'/task.json','{"status":"planning"}');await assert.rejects(f.dispatch(),/in_progress/);assert.equal(f.replies.length,0);
 f.put(f.task+'/task.json','{"status":"in_progress"}');
 f.chdir(c.binding.worktreePath);try{await assert.rejects(f.dispatch(),/source project root/);}finally{f.chdir(f.root);}
 await f.dispatch();f.bus.on('subagents:rpc:stop',params=>f.bus.emit('subagents:rpc:stop:reply:'+params.requestId,{success:false,error:'stop denied'}));
 await assert.rejects(f.call({action:'stop'}),/stop denied/);assert.equal(managedRecords(c.binding)[0].state,'running');
});


test('spawn failure stays unknown while its host lives and is released with the host',async t=>{
 const f=await stateFixture(t),c=f.prepared;f.failSpawn('ambiguous spawn failed');
 await assert.rejects(f.dispatch(),/ambiguous spawn/);const [record]=managedRecords(c.binding);assert.equal(record.state,'unknown');assert.equal(record.ownerPid,process.pid);assert.equal(record.agentId,undefined);
 await assert.rejects(f.run({action:'recover'}),/still alive/);assert.equal(managedRecords(c.binding)[0].state,'unknown');
 f.failSpawn(undefined);const next=await f.dispatch();assert.match(next.content[0].text,/Also running for this task: trellis-implement \(agent id unknown\)/);
 f.handlers.get('session_shutdown')();assert.deepEqual(managedRecords(c.binding),[]);
});

test('modified target runtime is rejected before execution/spawn, even if it attempts lock-time material changes',async t=>{
 const f=await readyFixture(t),c=f.prepared;
 // Change material during the second query, when the source lock is held.
 writeFileSync(join(c.binding.worktreePath,'.trellis/scripts/task.py'),`import pathlib,os,json
if pathlib.Path(${JSON.stringify(join(f.root,'.trellis/.runtime/pi-trellis/worktrees.lock'))}).exists():
 pathlib.Path(${JSON.stringify(f.task+'/prd.md')}).write_text('LATEST lock-time task material')
p=pathlib.Path('.trellis/.runtime/sessions')/(os.environ['TRELLIS_CONTEXT_ID']+'.json')
print(json.dumps({'current_task':json.loads(p.read_text()),'source':'session:'+os.environ['TRELLIS_CONTEXT_ID']}))
`);
 await assert.rejects(f.call({agent:'trellis-implement',prompt:'First line\n\tSecond line'}),/runtime is missing or modified/);
 assert.equal(f.replies.length,0);assert.deepEqual(managedRecords(c.binding),[]);
 assert.equal(readFileSync(join(f.root,f.task,'prd.md'),'utf8'),'Task requirements');
});

test('shutdown while spawn reply is pending releases the record and never revives a running lease',async t=>{
 const f=await stateFixture(t),c=f.prepared;
 f.bus.on('subagents:rpc:spawn',()=>f.handlers.get('session_shutdown')());
 await assert.rejects(f.dispatch(),/shut down during spawn/);
 assert.deepEqual(managedRecords(c.binding),[]);
});


test('supported source/target release mismatch rejects before provider ping/spawn or target CLI execution',async t=>{
 const f=await stateFixture(t),c=f.prepared;let ping=0;f.bus.on('subagents:rpc:ping',()=>{ping++;});
 const manifest=join(f.root,'.trellis/.pi-trellis.json'),original=readFileSync(manifest);const changed=JSON.parse(original);changed.runtimeReleaseId='pi-trellis-runtime-v1-'+'f'.repeat(64);writeFileSync(manifest,JSON.stringify(changed));await assert.rejects(f.dispatch(),/Unsupported project runtime release/);assert.equal(ping,0);assert.equal(f.replies.length,0);writeFileSync(manifest,original);
 const target=join(c.binding.worktreePath,'.trellis/.pi-trellis.json'),record=JSON.parse(readFileSync(target));record.runtimeReleaseId='pi-trellis-runtime-v1-'+'e'.repeat(64);writeFileSync(target,JSON.stringify(record));await assert.rejects(f.dispatch(),/Unsupported project runtime release/);assert.equal(f.replies.length,0);assert.deepEqual(managedRecords(c.binding),[]);
});

test('valid multiline dispatch prose retains exact lines through the registered tool',async t=>{
 const f=await stateFixture(t),c=f.prepared;await f.call({agent:'trellis-implement',prompt:'First line\n\tSecond line'});assert.match(f.replies[0].prompt,/First line\n\tSecond line/);assert.equal(managedRecords(c.binding)[0].agentId,'agent-1');
});

// Git's repository identity is fixed per fixture; resolve it once instead of on every record read.
const identities=new WeakMap();
const repositoryIdentity=f=>{if(!identities.has(f)){const dir=f.git('rev-parse','--git-common-dir');identities.set(f,dir.startsWith('/')?dir:join(f.root,dir));}return identities.get(f);};
const sourceIdentity=f=>({sourceRoot:f.root,repositoryIdentity:repositoryIdentity(f),taskDir:f.task});
const sourceRecords=f=>listSourceExecutions(sourceIdentity(f)).map(({record})=>record);
test('unbound source dispatch uses shared cwd, current materials, no binding and per-task overlap',async t=>{
 const f=await fixture(t);f.put(f.task+'/prd.md','UNCOMMITTED source material');
 const first=await f.dispatch();assert.equal(first.details.mode,'source');assert.equal(first.details.cwd,f.root);
 assert.equal(f.replies[0].options.cwd,f.root);assert.equal(f.replies[0].options.isolation,'off');
 const authority=JSON.parse(f.replies[0].prompt.split('\n')[3].slice('Trellis authority: '.length));assert.deepEqual(Object.keys(authority),['sourceRoot','executionRoot','requirementsFingerprint']);assert.equal(parseDispatchFacts(f.replies[0].prompt).executionRoot,f.replies[0].options.cwd);assert.doesNotMatch(f.replies[0].prompt,/spec\.md|raw SHA-256|source label|bytes/);
 assert.doesNotMatch(f.replies[0].prompt,/UNCOMMITTED source material|trellis-hook-injected/);assert.match(f.replies[0].prompt,/Trellis authority:/);assert.match(f.replies[0].prompt,/Shared directory: Other agents/);
 assert.doesNotMatch(f.replies[0].prompt,/Review base:|Trellis material revision:/);assert.equal(readBinding(f.root,f.task),undefined);
 const overlap=await f.dispatch();assert.match(overlap.content[0].text,/Also running for this task: trellis-implement \(agent-1\)/);await assert.rejects(f.run(),/source execution/);
 f.bus.emit('subagents:completed',{id:'agent-2'});
 const other='.trellis/tasks/other';f.put(other+'/task.json','{"status":"in_progress"}');f.put(other+'/prd.md','Other');f.put(other+'/implement.jsonl','{"file":".trellis/spec/spec.md"}');
 const second=await f.call({task:other,agent:'trellis-implement',prompt:'other work'});assert.equal(second.details.agentId,'agent-3');assert.doesNotMatch(second.content[0].text,/Also running/);
 assert.equal(sourceRecords(f)[0].state,'running');f.bus.emit('subagents:completed',{id:'agent-1'});assert.deepEqual(sourceRecords(f),[]);
 await f.dispatch('trellis-check');assert.equal(sourceRecords(f)[0].agentId,'agent-4');
 f.bus.emit('subagents:completed',{id:'agent-1'});assert.equal(sourceRecords(f)[0].state,'running');
 f.bus.emit('subagents:completed',{id:'agent-4'});f.put(f.task+'/task.json','{"status":"planning"}');await assert.rejects(f.dispatch(),/in_progress/);assert.equal(f.replies.length,4);
 f.put(f.task+'/task.json','{"status":"in_progress"}');f.bus.on('subagents:rpc:ping',()=>f.put(f.task+'/task.json','{"status":"planning"}'));await assert.rejects(f.dispatch(),/in_progress/);assert.deepEqual(sourceRecords(f),[]);
});
test('source early terminal, stop and shutdown preserve lifecycle truth',async t=>{
 const f=await stateFixture(t,false);f.bus.on('subagents:rpc:spawn',()=>f.bus.emit('subagents:completed',{id:'agent-1'}));
 await f.dispatch();assert.deepEqual(sourceRecords(f),[]);
 await f.dispatch();f.bus.on('subagents:rpc:stop',({requestId})=>f.bus.emit('subagents:rpc:stop:reply:'+requestId,{success:true}));
 await f.call({action:'stop'});assert.equal(sourceRecords(f)[0].state,'running');
 f.handlers.get('session_shutdown')();assert.deepEqual(sourceRecords(f),[]);
});
test('source dispatch status and lock-time binding changes reject before spawn',async t=>{
 const f=await fixture(t);f.put(f.task+'/task.json','{"status":"planning"}');await assert.rejects(f.dispatch(),/in_progress/);assert.equal(f.replies.length,0);
 f.put(f.task+'/task.json','{"status":"in_progress"}');f.bus.on('subagents:rpc:ping',()=>f.put(f.task+'/task.json','{"status":"planning"}'));
 await assert.rejects(f.dispatch(),/in_progress/);assert.deepEqual(sourceRecords(f),[]);
});
test('source ambiguous startup stays unknown until its host closes',async t=>{
 const f=await stateFixture(t,false);f.failSpawn('ambiguous source spawn');await assert.rejects(f.dispatch(),/ambiguous/);assert.equal(sourceRecords(f)[0].state,'unknown');
 f.failSpawn(undefined);assert.match((await f.dispatch()).content[0].text,/Also running for this task: trellis-implement \(agent id unknown\)/);
 f.handlers.get('session_shutdown')();assert.deepEqual(sourceRecords(f),[]);
});
test('source shutdown inside spawn releases the record without reviving a lease',async t=>{
 const f=await stateFixture(t,false);f.bus.on('subagents:rpc:spawn',()=>f.handlers.get('session_shutdown')());await assert.rejects(f.dispatch(),/shut down during spawn/);
 assert.deepEqual(sourceRecords(f),[]);
});

test('records of exited or closed owners are stale and pruned; live foreign owners are reported',async t=>{
 const f=await stateFixture(t,false);
 const base={...sourceIdentity(f),version:1,mode:'source',role:'trellis-implement',state:'running',createdAt:new Date().toISOString(),agentId:'foreign'};
 const put=record=>{mkdirSync(sourceExecutionDir(record),{recursive:true});writeFileSync(sourceExecutionFile(record),JSON.stringify(record));return record;};
 // Crashed process, and a closed host of this process whose shutdown cleanup never ran.
 put({...base,requestId:'00000000-0000-4000-8000-000000000001',ownerPid:deadPid(),ownerToken:'gone'});
 put({...base,requestId:'00000000-0000-4000-8000-000000000002',ownerPid:process.pid,ownerToken:'closed-host'});
 const first=await f.dispatch();assert.equal(first.details.agentId,'agent-1');assert.deepEqual(sourceRecords(f).map(r=>r.agentId),['agent-1']);
 f.bus.emit('subagents:completed',{id:'agent-1'});
 // Another live Pi process (the parent of this test) keeps its lease and is reported.
 put({...base,requestId:'00000000-0000-4000-8000-000000000003',ownerPid:process.ppid,ownerToken:'other-process'});
 const next=await f.dispatch();assert.match(next.content[0].text,/Also running for this task: trellis-implement \(foreign\)/);
 f.bus.emit('subagents:completed',{id:next.details.agentId});assert.deepEqual(sourceRecords(f).map(r=>r.agentId),['foreign']);
 await assert.rejects(f.run({confirm:false}),/source execution/);
});
test('source record reader interoperates with Python create preview and rejects malformed leases',async t=>{
 const f=await fixture(t);await f.dispatch();
 const script=new URL('../runtime/query-worktree.py',import.meta.url).pathname;
 assert.equal(JSON.parse(execFileSync('python3',['-B',script,'--cwd',f.root,'--task',f.task],{encoding:'utf8'})).ok,true);
 await assert.rejects(f.run({confirm:false}),/source execution/);
 f.bus.emit('subagents:completed',{id:'agent-1'});const preview=await f.run({confirm:false});assert.equal(preview.preview,true);
});

test('provider ping introducing a binding never switches an unbound dispatch silently',async t=>{
 const f=await fixture(t);f.bus.on('subagents:rpc:ping',()=>execFileSync('python3',['-B',join(f.root,'.trellis/scripts/worktree.py'),'create','--task',f.task,'--confirm'],{cwd:f.root,stdio:'pipe'}));
 await assert.rejects(f.dispatch(),/became bound/);assert.equal(f.replies.length,0);assert.deepEqual(sourceRecords(f),[]);
});

test('invalid source execution blocks Python create and dispatch before mutation and preserves record',async t=>{
 const f=await stateFixture(t,false);await f.dispatch();const [r]=sourceRecords(f);f.bus.emit('subagents:completed',{id:'agent-1'});
 const file=sourceExecutionFile(r);
 for(const raw of ['null',JSON.stringify({...r,ownerPid:0}),JSON.stringify({...r,version:true}),JSON.stringify({...r,taskDir:'.trellis/tasks/wrong'}),JSON.stringify({...r,state:'completed'}),JSON.stringify({...r,requestId:'00000000-0000-4000-8000-00000000ffff'})]) {
  writeFileSync(file,raw);await assert.rejects(f.run({confirm:false}));await assert.rejects(f.dispatch(),/source execution|execution record|request id|Record/i);assert.equal(readFileSync(file,'utf8'),raw);assert.equal(readBinding(f.root,f.task),undefined);
 }
 // Atomic-write temporaries and unrelated names are not records.
 rmSync(file);writeFileSync(join(sourceExecutionDir(r),'.binding-x.tmp'),'partial');writeFileSync(join(sourceExecutionDir(r),'notes.json'),'null');
 assert.equal((await f.run({confirm:false})).preview,true);
});

test('any roles share a task, report each other and stop together',async t=>{
 for(const managed of [false,true]) await t.test(managed?'managed':'source',async child=>{
  const f=managed?await readyFixture(child):await fixture(child);const records=()=>managed?managedRecords(f.prepared.binding):sourceRecords(f);
  const r1=await f.dispatch('trellis-research'),r2=await f.dispatch('trellis-research'),impl=await f.dispatch('trellis-implement'),check=await f.dispatch('trellis-check');
  assert.deepEqual([r1,r2,impl,check].map(r=>r.details.agentId),['agent-1','agent-2','agent-3','agent-4']);assert.equal(records().length,4);
  assert.doesNotMatch(r1.content[0].text,/Also running/);
  assert.match(check.content[0].text,/Also running for this task: (?=.*trellis-research \(agent-1\))(?=.*trellis-research \(agent-2\))(?=.*trellis-implement \(agent-3\))/);
  // Lifecycle writes still wait for every running execution.
  if(managed){await assert.rejects(f.run({action:'prepare'}),/active|unknown/);await assert.rejects(f.run({action:'remove',integratedInto:'HEAD'}),/running|unknown/);}
  else await assert.rejects(f.run({confirm:false}),/source execution/);
  // Terminal evidence removes only its own record, even while another operation holds the lock.
  const {acquireBindingLock}=await import('../lib/bindings.ts');const release=acquireBindingLock(f.root);
  try{f.bus.emit('subagents:completed',{id:'agent-1'});}finally{release();}
  assert.deepEqual(records().map(r=>r.agentId).sort(),['agent-2','agent-3','agent-4']);
  const stopped=[];f.bus.on('subagents:rpc:stop',({requestId,agentId})=>{stopped.push(agentId);f.bus.emit('subagents:rpc:stop:reply:'+requestId,{success:true});});
  const stop=await f.call({action:'stop'});
  assert.deepEqual(stopped.sort(),['agent-2','agent-3','agent-4']);assert.deepEqual(stop.details.agentIds.sort(),stopped);assert.equal(records().length,3);
  for(const id of stopped)f.bus.emit('subagents:failed',{id});assert.deepEqual(records(),[]);
 });
});
test('Python source decoder matches UTF16 astral and escaped surrogate bounds',async t=>{
 const f=await stateFixture(t,false);await f.dispatch();const [r]=sourceRecords(f);f.bus.emit('subagents:completed',{id:'agent-1'});
 const file=sourceExecutionFile(r),pid=deadPid();
 for(const value of ['😀'.repeat(129),'\ud800'.repeat(257)]) {
  writeFileSync(file,JSON.stringify({...r,ownerPid:pid,ownerToken:value}));assert.throws(()=>listSourceExecutions(r));await assert.rejects(f.run({confirm:false}),/identifier/);
 }
 for(const value of ['😀'.repeat(128),'\ud800'.repeat(256)]) {
  writeFileSync(file,JSON.stringify({...r,ownerPid:pid,ownerToken:value}));assert.equal(listSourceExecutions(r)[0].record.ownerToken,value);assert.equal((await f.run({confirm:false})).preview,true);
 }
});

test('selected role isolation: broken check does not block implement/research, but invalid role source spawns zero',async t=>{
 const f=await readyFixture(t),c=f.prepared;f.put(f.task+'/check.jsonl','{"file":"source-missing"}');
 await f.dispatch();f.bus.emit('subagents:completed',{id:'agent-1'});await assert.rejects(f.dispatch('trellis-check'),/source-missing/);assert.equal(f.replies.length,1);
 await f.dispatch('trellis-research');assert.equal(f.replies.length,2);f.bus.emit('subagents:completed',{id:'agent-2'});
 rmSync(join(f.root,f.task,'prd.md'));await assert.rejects(f.dispatch(),/Source material/);assert.equal(f.replies.length,2);assert.deepEqual(managedRecords(c.binding),[]);
});
test('source/managed source requirements changed after first role query refuse spawn with no lease',async t=>{
 const {mockPython}=await import('./runtime-fixture.mjs');
 for(const managed of [false,true]) await t.test(managed?'managed drift':'source drift',async child=>{
  const f=managed?await readyFixture(child):await fixture(child);const binding=managed?f.prepared.binding:undefined;
  let count=0;
  mockPython(child,f.root,(args)=>{
   if(!args.includes('--role'))return;
   const stdout=execFileSync(process.env.TRELLIS_PYTHON||'python3',args,{cwd:f.root,encoding:'utf8'});
   if(++count===1)f.put(f.task+'/prd.md','CHANGED after graph before rendering');
   return {stdout};
  });
  await assert.rejects(f.dispatch(),/changed during prompt rendering/);assert.equal(f.replies.length,0);
  assert.deepEqual(binding?managedRecords(binding):sourceRecords(f),[]);
 });
});
test('target adapter missing rejects managed spawn without executing target CLI',async t=>{
 const f=await stateFixture(t),c=f.prepared;writeFileSync(join(c.binding.worktreePath,'.pi/settings.json'),'{}');
 await assert.rejects(f.dispatch(),/target\/user settings/);assert.equal(f.replies.length,0);assert.deepEqual(managedRecords(c.binding),[]);
});

test('target checkout size and changes during rendering do not block managed spawn',async t=>{
 const f=await readyFixture(t),c=f.prepared;const {mockPython}=await import('./runtime-fixture.mjs');let queries=0;
 const venv=join(c.binding.worktreePath,'.venv');mkdirSync(venv);for(let i=0;i<10050;i++)writeFileSync(join(venv,`f${i}`),'');
 mockPython(t,f.root,args=>{
  if(!args.includes('--role'))return;
  const stdout=execFileSync(process.env.TRELLIS_PYTHON||'python3',args,{cwd:f.root,encoding:'utf8'});
  if(++queries===2)writeFileSync(join(c.binding.worktreePath,'code.txt'),'changed during rendering');
  return {stdout};
 });
 const result=await f.dispatch();assert.equal(result.details.mode,'managed');assert.equal(f.replies.length,1);assert.equal(managedRecords(c.binding)[0].state,'running');
});

test('research role status matrix dispatches planning without active task, start or hooks',async t=>{
 for(const managed of [false,true]) await t.test(managed?'managed':'source',async child=>{
  const f=managed?await readyFixture(child):await fixture(child);
  f.setActive(undefined);
  await assert.rejects(f.call({agent:'trellis-research',prompt:'research'}),/No task selected/);
  assert.equal(f.replies.length,0);
  for(const status of ['planning','in_progress','review','completed','done','unknown',null,{},false]) {
   const record=JSON.stringify({status});f.put(f.task+'/task.json',record);
   for(const agent of ['trellis-research','trellis-implement','trellis-check']) {
    const before=f.replies.length;
    const allowed=status==='in_progress'||(agent==='trellis-research'&&status==='planning');
    const request=()=>f.call({task:f.task,agent,prompt:'scoped research/work'});
    if(allowed) {
     const result=await request();assert.equal(result.details.mode,managed?'managed':'source');
     assert.match(f.replies.at(-1).prompt,/Do not start\/finish\/archive tasks, run hooks/);
     if(agent==='trellis-research')assert.match(f.replies.at(-1).prompt,/do not modify product code/);
     f.bus.emit('subagents:completed',{id:result.details.agentId});
    } else {await assert.rejects(request(),/must be/);assert.equal(f.replies.length,before);}
    assert.equal(readFileSync(join(f.root,f.task,'task.json'),'utf8'),record);
    assert.equal(existsSync(join(f.root,'.trellis/.runtime/sessions')),false);
   }
  }
 });
});

test('research rejects status drift after native facts in both directories without spawn or lease',async t=>{
 for(const managed of [false,true]) await t.test(managed?'managed':'source',async child=>{
  const f=managed?await readyFixture(child):await fixture(child);
  f.put(f.task+'/task.json','{"status":"planning"}');let queries=0;
  mockPython(child,f.root,args=>{
   if(!args.includes('--role'))return;
   const stdout=execFileSync(process.env.TRELLIS_PYTHON||'python3',args,{cwd:f.root,encoding:'utf8'});
   if(++queries===2)f.put(f.task+'/task.json','{"status":"completed"}');
   return {stdout};
  });
  await assert.rejects(f.dispatch('trellis-research'),/planning or in_progress/);
  assert.equal(f.replies.length,0);assert.equal(queries,2);
  assert.deepEqual(managed?managedRecords(f.prepared.binding):sourceRecords(f),[]);
 });
});

test('planning research keeps task and prepared binding requirements',async t=>{
 const f=await fixture(t);f.put(f.task+'/task.json','{"status":"planning"}');await f.run();
 await assert.rejects(f.dispatch('trellis-research'),/ready worktree/);assert.equal(f.replies.length,0);
 await f.run({action:'prepare',role:'research'});
 rmSync(join(f.root,f.task,'prd.md'));await assert.rejects(f.dispatch('trellis-research'),/Source material/);
 assert.equal(f.replies.length,0);assert.deepEqual(managedRecords(readBinding(f.root,f.task)),[]);
});

const scoped=fn=>t=>cwdScope.run({},()=>fn(t));
const smoke=new Set([
 'shared and managed dispatch forward explicit models but omit default overrides',
 'dispatch old call shape/optional empty task works; stop requires no agent/prompt and waits for terminal evidence',
 'shutdown releases leases of the children it stops and rejects later calls',
 'source early terminal, stop and shutdown preserve lifecycle truth',
 'failed/unknown provider stop retains lease; source task and actual host cwd/config remain required',
 'research role status matrix dispatches planning without active task, start or hooks',
 'research rejects status drift after native facts in both directories without spawn or lease',
 'planning research keeps task and prepared binding requirements',
 'supported source/target release mismatch rejects before provider ping/spawn or target CLI execution',
 'dispatch requires ready, uses target cwd/off, returns real id and prevents same-dir overlap',
 'modified target runtime is rejected before execution/spawn, even if it attempts lock-time material changes',
 'unbound source dispatch uses shared cwd, current materials, no binding and per-task overlap',
 'target checkout size and changes during rendering do not block managed spawn',
 'selected role isolation: broken check does not block implement/research, but invalid role source spawns zero',
 'source/managed source requirements changed after first role query refuse spawn with no lease',
 'any roles share a task, report each other and stop together',
 'records of exited or closed owners are stale and pruned; live foreign owners are reported',
 'invalid source execution blocks Python create and dispatch before mutation and preserves record',
 'spawn failure stays unknown while its host lives and is released with the host',
]);
describe('dispatch smoke integrations',()=>{for(const c of cases.filter(({name})=>smoke.has(name)))it(c.name,scoped(c.fn));});
