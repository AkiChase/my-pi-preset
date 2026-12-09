import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { canonicalPath } from '../lib/config.ts';
import { activeSourceExecutions, listSourceExecutions, pruneSourceExecutions, removeSourceExecution, sourceExecutionDir, sourceExecutionFile, writeSourceExecution } from '../lib/source-executions.ts';
import { admit, MAX_RECORDS, ownerAlive, registerHost } from '../lib/execution-records.ts';
const ID='00000000-0000-4000-8000-000000000001', ID2='00000000-0000-4000-8000-000000000002';
function fixture(t) {
 const root=canonicalPath(mkdtempSync(join(tmpdir(),'source-execution-')));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const host=registerHost();t.after(host.release);
 const record={version:1,mode:'source',sourceRoot:root,repositoryIdentity:root,taskDir:'.trellis/tasks/test',requestId:ID,role:'trellis-implement',state:'running',ownerPid:process.pid,ownerToken:host.token,createdAt:'today',agentId:'real-id'};
 return {root,record,host};
}
const deadPid=()=>spawnSync(process.execPath,['-e','0']).pid;
test('one record file per dispatch inside a per-task directory; removal deletes only its own file',t=>{
 const {record}=fixture(t);assert.deepEqual(listSourceExecutions(record),[]);
 writeSourceExecution(record);writeSourceExecution({...record,requestId:ID2,role:'trellis-research'});
 assert.deepEqual(listSourceExecutions(record).map(({record})=>record.requestId).sort(),[ID,ID2]);
 assert.equal(sourceExecutionFile(record),join(sourceExecutionDir(record),ID+'.json'));
 assert.notEqual(sourceExecutionDir(record),sourceExecutionDir({...record,taskDir:'.trellis/tasks/other'}));
 removeSourceExecution(record);removeSourceExecution(record);
 assert.deepEqual(activeSourceExecutions(record).map(r=>r.requestId),[ID2]);
});
test('owner liveness: closed same-process hosts and exited processes are stale and pruned',t=>{
 const {record,host}=fixture(t);
 writeSourceExecution(record);
 writeSourceExecution({...record,requestId:ID2,ownerPid:deadPid()});
 assert.equal(ownerAlive(record),true);assert.equal(ownerAlive({ownerPid:process.ppid,ownerToken:'foreign'}),true);
 assert.deepEqual(activeSourceExecutions(record).map(r=>r.requestId),[ID]);
 pruneSourceExecutions(record);assert.deepEqual(listSourceExecutions(record).map(({record})=>record.requestId),[ID]);
 host.release();assert.equal(ownerAlive(record),false);assert.deepEqual(activeSourceExecutions(record),[]);
 pruneSourceExecutions(record);assert.deepEqual(readdirSync(sourceExecutionDir(record)),[]);
});
test('admission lets research share a task and keeps implement/check exclusive',()=>{
 for(const role of ['trellis-research','trellis-implement','trellis-check'])admit(role,[]);
 admit('trellis-research',[{role:'trellis-research'},{role:'trellis-research'}]);
 for(const role of ['trellis-implement','trellis-check'])assert.throws(()=>admit(role,[{role:'trellis-research'}]),/running\/unknown trellis-research/);
 for(const held of ['trellis-implement','trellis-check'])assert.throws(()=>admit('trellis-research',[{role:'trellis-research'},{role:held}]),new RegExp(held));
});
test('source invalid JSON, owner, identity, state, name, null, oversized and symlink records fail closed',t=>{
 const {root,record}=fixture(t);const file=sourceExecutionFile(record);mkdirSync(join(file,'..'),{recursive:true});
 for(const raw of ['null','{',JSON.stringify({...record,ownerPid:0}),JSON.stringify({...record,taskDir:'.trellis/tasks/other'}),JSON.stringify({...record,state:'completed'}),JSON.stringify({...record,requestId:ID2}),' '.repeat(65537)]) {
  writeFileSync(file,raw);assert.throws(()=>listSourceExecutions(record));
 }
 rmSync(file);writeFileSync(join(root,'other'),'{}');symlinkSync(join(root,'other'),file);assert.throws(()=>listSourceExecutions(record));assert.throws(()=>writeSourceExecution({...record}));
 assert.throws(()=>writeSourceExecution({...record,requestId:'not-a-uuid'}),/request id/);
});
test('non-record names are ignored and the per-directory record count is bounded',t=>{
 const {record}=fixture(t);const directory=sourceExecutionDir(record);mkdirSync(directory,{recursive:true});
 writeFileSync(join(directory,'.binding-x.tmp'),'partial');writeFileSync(join(directory,'0'.repeat(64)+'.json'),'null');
 assert.deepEqual(listSourceExecutions(record),[]);
 for(let i=0;i<=MAX_RECORDS;i++)writeSourceExecution({...record,requestId:`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`});
 assert.throws(()=>listSourceExecutions(record),/limit/);
});
test('source record ancestors cannot alias local or external directories',t=>{
 const {root,record}=fixture(t);mkdirSync(join(root,'.trellis/.runtime/pi-trellis'),{recursive:true});mkdirSync(join(root,'alias'));
 symlinkSync(join(root,'alias'),join(root,'.trellis/.runtime/pi-trellis/source-executions'));assert.throws(()=>sourceExecutionDir(record));assert.throws(()=>sourceExecutionFile(record));
});
