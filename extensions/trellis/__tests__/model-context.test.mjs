import './host-env.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, statSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import trellis, { __internals } from '../index.ts';
import { hasTrellisStartup, latestTrellisState } from '../lib/model-context.ts';
import { copyRuntimeFixture, mockPython } from './runtime-fixture.mjs';

function host(t, options={}) {
 const root=options.root??copyRuntimeFixture(t,{user:'SnapshotDeveloper'}), branch=options.branch??[];
 const handlers=new Map(), direct=[];
 trellis({on:(n,h)=>{handlers.set(n,h);return()=>handlers.delete(n);},registerCommand:()=>{},registerTool:()=>{},registerMessageRenderer:()=>{},
  events:{on:()=>()=>{},emit:()=>{}},sendMessage:m=>direct.push(m),getAllTools:()=>[]});
 const ctx={cwd:root,hasUI:options.full??false,ui:{},sessionManager:{getSessionId:()=>options.id??'startup-owner',getSessionFile:()=>undefined,getBranch:()=>branch}};
 const key=__internals.contextKey(root,ctx);
 const put=(p,text)=>{mkdirSync(dirname(join(root,p)),{recursive:true});writeFileSync(join(root,p),text);};
 const persist=result=>{if(result?.message)branch.push({type:'custom_message',id:String(branch.length+1),parentId:branch.at(-1)?.id??null,timestamp:new Date().toISOString(),...result.message});};
 const before=async(prompt='continue',persisted=true)=>{
  const sections={},result=await handlers.get('before_agent_start')({prompt,systemPromptOptions:{sections}},ctx);
  if(persisted)persist(result);assert.equal(direct.length,0,'before_agent_start must return an SDK-persisted message, not send a draft');
  return {sections,result};
 };
 const turnEnd=async(entries=[],persisted=true)=>{
  const result=await handlers.get('turn_end')({type:'turn_end',turnIndex:0,message:{},toolResults:[],messageEntryId:'m1',toolResultEntryIds:[],outcome:'completed',entries},ctx);
  if(persisted&&result?.entries){
   for(const entry of result.entries.slice(entries.length)){
    if(entry.type==='custom_message')branch.push({type:'custom_message',id:String(branch.length+1),parentId:branch.at(-1)?.id??null,timestamp:new Date().toISOString(),...entry});
   }
  }
  assert.equal(direct.length,0,'turn_end must return boundary drafts, not call sendMessage');
  return result;
 };
 const invalidate=()=>handlers.get('tool_result')({toolName:'bash',input:{command:'python3 .trellis/scripts/task.py current'}},ctx);
 const bind=(status='planning')=>{
  put('.trellis/tasks/context-test/task.json',JSON.stringify({id:'context-test',title:'Live task',status,children:[]}));
  put('.trellis/tasks/context-test/prd.md','Approved task material');
  put(`.trellis/.runtime/sessions/${key}.json`,JSON.stringify({current_task:'.trellis/tasks/context-test'}));
 };
 return {root,branch,handlers,ctx,put,persist,before,turnEnd,invalidate,bind};
}

 test('ordinary compact startup preserves original overview substance, omits main Git/identity and supplies only fixed system rules',async t=>{
  const f=host(t),first=await f.before();
  assert.deepEqual(Object.keys(first.sections),['trellis-rules']);
  assert.match(first.result.message.content,/<session-overview>[\s\S]*(?:Active tasks at startup:|No active tasks at startup\.)[\s\S]*Trellis CLI/);
  assert.match(first.result.message.content,/Project root \(materials\/CLI and product code\)/);
  assert.match(first.result.message.content,/Session switching: \/cd <dir>/);
  assert.match(first.result.message.content,/trellis_worktree_enter/);
  assert.doesNotMatch(first.result.message.content,/--task <task>|Before the first managed operation|Journal:/);
  assert.doesNotMatch(first.result.message.content,/Developer:|(?:Source )?Git:|<trellis-workflow>/);
  assert.doesNotMatch(first.sections['trellis-rules'],/SnapshotDeveloper|context-test|Journal:/);
  assert.ok(hasTrellisStartup(f.branch,f.root));assert.match(latestTrellisState(f.branch,f.root),/No active task/);
  const second=await f.before();assert.deepEqual(second.sections,first.sections);assert.equal(second.result,undefined);
 });

 test('full startup keeps filtered workflow text and its existing budget, without per-turn breadcrumb blocks in the snapshot',async t=>{
  const f=host(t,{full:true});
  f.put('.trellis/workflow.md','# Kept head\n[Codex]\nOTHER_PLATFORM\n[/Codex]\n[Pi]\nPI_CONTENT\n[/Pi]\n'+('Full workflow content\n'.repeat(1000))+'\n[workflow-state:no_task]\nSTATE_ONLY\n[/workflow-state:no_task]\n');
  const {sections,result}=await f.before(),content=result.message.content;
  assert.match(content,/<trellis-workflow>[\s\S]*Kept head[\s\S]*PI_CONTENT[\s\S]*truncated by pi-trellis/);
  assert.doesNotMatch(content,/OTHER_PLATFORM/);
  assert.match(content,/STATE_ONLY/);assert.equal(content.match(/STATE_ONLY/g).length,1);
  const workflow=content.split('<trellis-workflow>\n')[1].split('\n</trellis-workflow>')[0];
  assert.ok(workflow.length>=14000&&workflow.length<14600);assert.equal(sections['trellis-workflow'],undefined);
 });

 test('task/phase/error changes append only live state; CLI, Git, identity and task-list changes cannot replace startup or system',async t=>{
  const f=host(t),first=await f.before(),original=JSON.stringify(f.branch[0]);
  f.put('.trellis/.developer','changed-identity');f.put('external-uncommitted.txt','new git state');
  f.bind();await f.invalidate();const changed=await f.before();
  assert.deepEqual(changed.sections,first.sections);assert.match(changed.result.message.content,/Status: planning/);
  assert.doesNotMatch(changed.result.message.content,/<session-overview>|<trellis-workflow>|changed-identity/);
  assert.equal(JSON.stringify(f.branch[0]),original);assert.equal((await f.before()).result,undefined);
  const file=join(f.root,'.trellis/workflow.md'),mtime=statSync(file).mtimeMs;
  f.put('.trellis/workflow.md',readFileSync(file,'utf8').replace('[workflow-state:planning]','[workflow-state:planning]\nNEW_BREADCRUMB'));
  utimesSync(file,new Date(),new Date(mtime+5000));await f.invalidate();const phase=await f.before();
  assert.match(phase.result.message.content,/NEW_BREADCRUMB/);assert.deepEqual(phase.sections,first.sections);
  f.put('.trellis/tasks/context-test/task.json',JSON.stringify({status:{invalid:true}}));await f.invalidate();
  const failure=await f.before();assert.match(failure.result.message.content,/task_error/);assert.deepEqual(failure.sections,first.sections);
  assert.equal((await f.before()).result,undefined);assert.equal(JSON.stringify(f.branch[0]),original);
 });

 test('returned unpersisted startup and live state drafts retry; branch records, not process memory, confirm delivery',async t=>{
  const f=host(t),a=await f.before('first',false),b=await f.before('retry',false);
  assert.equal(a.result.message.content,b.result.message.content);assert.equal(f.branch.length,0);
  f.persist(b.result);assert.equal((await f.before()).result,undefined);
  f.bind();await f.invalidate();const state=await f.before('state',false),retry=await f.before('retry-state',false);
  assert.equal(state.result.message.content,retry.result.message.content);assert.doesNotMatch(state.result.message.content,/<session-overview>/);
  f.persist(retry.result);assert.equal((await f.before()).result,undefined);
 });

 test('fresh factories, inherited forks and compaction preserve startup; an abandoned branch can initialize',async t=>{
  const f=host(t);await f.before();
  const reopened=host(t,{root:f.root,branch:f.branch});assert.equal((await reopened.before()).result,undefined);
  const inherited=host(t,{root:f.root,branch:[...f.branch],id:'fork-owner'});assert.equal((await inherited.before()).result,undefined);
  inherited.branch.push({type:'compaction',id:'compact',parentId:inherited.branch.at(-1).id,timestamp:new Date().toISOString(),summary:'Summary',firstKeptEntryId:'compact',tokensBefore:1});
  const compacted=host(t,{root:f.root,branch:inherited.branch,id:'fork-owner'});assert.equal((await compacted.before()).result,undefined);
  const abandoned=host(t,{root:f.root,branch:[],id:'before-startup'});assert.match((await abandoned.before()).result.message.content,/<session-overview>/);
 });

 test('legacy mixed system snapshots prevent duplication, but do not confirm task-state drafts or grant authority',async t=>{
  const f=host(t,{branch:[{type:'message',id:'legacy',parentId:null,timestamp:new Date().toISOString(),message:{role:'system',timestamp:0,sections:{'session-overview':'Legacy startup'}}}]});
  const first=await f.before();assert.doesNotMatch(first.result.message.content,/<session-overview>/);assert.match(first.result.message.content,/No active task/);
  assert.equal((await f.before()).result,undefined);
 });

 test('workflow content hash deduplicates across checkout switches but overview refreshes',async t=>{
  const f=host(t,{full:true});f.put('.trellis/workflow.md','# Same workflow\n[workflow-state:no_task]\nNONE\n[/workflow-state:no_task]\n');await f.before();
  const other=copyRuntimeFixture(t,{git:true});writeFileSync(join(other,'.trellis/workflow.md'),'# Same workflow\n[workflow-state:no_task]\nNONE\n[/workflow-state:no_task]\n');
  const switched=host(t,{root:other,branch:f.branch,full:true});const result=await switched.before('continue');assert.match(result.result.message.content,/<session-overview>/);assert.doesNotMatch(result.result.message.content,/<trellis-workflow>/);
  writeFileSync(join(other,'.trellis/workflow.md'),'# Changed workflow\n[workflow-state:no_task]\nNONE\n[/workflow-state:no_task]\n');const changed=await switched.before('continue');assert.match(changed.result.message.content,/<trellis-workflow>[\s\S]*Changed workflow/);
 });

 test('session_shutdown clears module caches for the next checkout',async t=>{
  const f=host(t);let calls=0;mockPython(t,f.root,args=>{if(args[0].endsWith('get_context.py')){calls++;return {stdout:'{}'};}});
  const key=__internals.contextKey(f.root,f.ctx);await __internals.loadContext(f.root,key);await __internals.loadContext(f.root,key);assert.equal(calls,1);
  await f.handlers.get('session_shutdown')({},f.ctx);await __internals.loadContext(f.root,key);assert.equal(calls,2);
 });

 test('late startup after shutdown or session replacement cannot append or confirm a snapshot',async t=>{
  for(const boundary of ['session_shutdown','session_start']) {
   const f=host(t),pending=f.before();
   const replacement={...f.ctx,sessionManager:{...f.ctx.sessionManager,getSessionId:()=>boundary}};
   await f.handlers.get(boundary)({},replacement);
   const late=await pending;assert.equal(late.result,undefined);assert.equal(f.branch.length,0);assert.deepEqual(late.sections,{});
  }
 });

 test('turn_end appends live state immediately after task changes, preserves prior drafts, and deduplicates the next before_agent_start',async t=>{
  const f=host(t);
  assert.equal(await f.turnEnd(),undefined,'turn_end must not emit before initial startup state exists on the branch');
  await f.before();
  assert.equal(await f.turnEnd(),undefined,'turn_end is a no-op when task state is unchanged');
  f.bind('in_progress');await f.invalidate();
  const prior={type:'custom_message',customType:'other-ext',content:'keep',display:false};
  const ended=await f.turnEnd([prior]);
  assert.equal(ended.continue,undefined);
  assert.equal(ended.entries.length,2);
  assert.deepEqual(ended.entries[0],prior);
  assert.equal(ended.entries[1].type,'custom_message');
  assert.equal(ended.entries[1].customType,'trellis-task-state');
  assert.equal(ended.entries[1].display,true);
  assert.match(ended.entries[1].content,/Active task: \.trellis\/tasks\/context-test/);
  assert.match(ended.entries[1].content,/Status: in_progress/);
  assert.equal((await f.before()).result,undefined,'next before_agent_start deduplicates state already persisted at turn_end');
  assert.equal(await f.turnEnd(),undefined,'repeated turn_end without further change is a no-op');
  f.put('.trellis/tasks/context-test/task.json',JSON.stringify({status:{invalid:true}}));await f.invalidate();
  const errored=await f.turnEnd();
  assert.match(errored.entries[0].content,/Status: task_error/);
  assert.equal((await f.before()).result,undefined);
 });

 test('late turn_end after shutdown or session replacement cannot append a stale state draft',async t=>{
  for(const boundary of ['session_shutdown','session_start']) {
   const f=host(t);await f.before();
   f.bind('in_progress');await f.invalidate();
   const pending=f.turnEnd([],false);
   const replacement={...f.ctx,sessionManager:{...f.ctx.sessionManager,getSessionId:()=>boundary}};
   await f.handlers.get(boundary)({},replacement);
   assert.equal(await pending,undefined);
  }
 });
