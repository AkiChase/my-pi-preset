import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { copyRuntimeFixture } from './runtime-fixture.mjs';
import { queryWorktree, requireMaterials } from '../lib/worktree-query.ts';

function fixture(t){
 const root=copyRuntimeFixture(t,{git:true});const task='.trellis/tasks/test';
 const put=(path,data)=>{mkdirSync(join(root,path,'..'),{recursive:true});writeFileSync(join(root,path),data);};
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 put(task+'/task.json','{"status":"in_progress"}');put(task+'/prd.md','requirements');put(task+'/research/topic.md','research');put('.trellis/spec/spec.md','spec');
 for(const role of ['implement','check'])put(task+'/'+role+'.jsonl','{"file":".trellis/spec/spec.md"}\n{"file":".trellis/tasks/test/research/topic.md"}\n');
 git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
 return {root,task,put,git};
}

test('current checkout material query needs no binding and preserves role isolation',async t=>{
 const f=fixture(t);f.put('.trellis/.runtime/pi-trellis/binding.json','invalid legacy marker');f.put('.trellis/.runtime/worktree-marker.json','invalid legacy marker');f.put(f.task+'/check.jsonl','{"file":"missing.md"}');
 const implement=requireMaterials(await queryWorktree(f.root,f.task,false,undefined,false,'implement'));assert.equal(implement.sourceRoot,f.root);assert.equal(implement.materialRoot,f.root);assert.equal(implement.taskPath,join(f.root,f.task));assert.equal(implement.references.length,2);
 const check=await queryWorktree(f.root,f.task,false,undefined,false,'check');assert.equal(check.materials.state,'invalid');assert.equal(check.issues[0].code,'material_missing');
 const research=requireMaterials(await queryWorktree(f.root,f.task,false,undefined,false,'research'));assert.equal(research.manifest,null);assert.deepEqual(research.references,[]);
 assert.equal(readFileSync(join(f.root,'.trellis/.runtime/pi-trellis/binding.json'),'utf8'),'invalid legacy marker');
});

test('planning research is read-only while implement/check require in_progress',async t=>{
 const f=fixture(t),before=readFileSync(join(f.root,f.task,'task.json'));f.put(f.task+'/task.json','{"status":"planning"}');const record=readFileSync(join(f.root,f.task,'task.json'));
 assert.equal(requireMaterials(await queryWorktree(f.root,f.task,true,undefined,false,'research')).state,'valid');
 for(const role of ['implement','check']){const result=await queryWorktree(f.root,f.task,true,undefined,false,role);assert.equal(result.materials.state,'invalid');assert.equal(result.issues[0].code,'source_not_approved');}
 assert.equal(readFileSync(join(f.root,f.task,'task.json'),'utf8'),record.toString());assert.notEqual(before,record);assert.equal(existsSync(join(f.root,'.trellis/.runtime/sessions')),false);
});

test('linked worktree reads only its local uncommitted materials',async t=>{
 const f=fixture(t),target=join(f.root,'.worktree/linked');f.git('worktree','add','-b','linked',target,'HEAD');
 const put=(path,data)=>{mkdirSync(join(target,path,'..'),{recursive:true});writeFileSync(join(target,path),data);};put(f.task+'/prd.md','linked requirements');put('.trellis/spec/spec.md','linked spec');
 const materials=requireMaterials(await queryWorktree(target,f.task,false,undefined,false,'implement'));assert.equal(materials.sourceRoot,target);assert.equal(materials.workflowPath,join(target,'.trellis/workflow.md'));assert.ok(materials.references.some(ref=>ref.path===join(target,'.trellis/spec/spec.md')));
 assert.equal(readFileSync(join(f.root,f.task,'prd.md'),'utf8'),'requirements');assert.equal(readFileSync(join(f.root,'.trellis/spec/spec.md'),'utf8'),'spec');
});
