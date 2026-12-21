import './host-env.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { copyRuntimeFixture } from './runtime-fixture.mjs';

// Trellis resource root; tests never depend on the process cwd.
const pkg=fileURLToPath(new URL('..',import.meta.url));

const python = execFileSync('which', [process.env.TRELLIS_PYTHON || 'python3'], {encoding:'utf8'}).trim();
function fixture(t, { supported = false } = {}) {
 const root=supported?copyRuntimeFixture(t,{git:true}):realpathSync(mkdtempSync(join(tmpdir(),'pi-real-runtime-'))); if(!supported)t.after(()=>rmSync(root,{recursive:true,force:true}));
 const put=(path,data)=>{mkdirSync(join(root,path,'..'),{recursive:true});writeFileSync(join(root,path),typeof data==='string'?data:JSON.stringify(data));};
 if(!supported)cpSync(resolve(pkg,'runtime'),join(root,'.trellis/scripts'),{recursive:true});
 const env={...process.env,PYTHONDONTWRITEBYTECODE:'1',TRELLIS_CONTEXT_ID:'own'};
 for(const key of Object.keys(env))if(key.startsWith('GIT_') || /SESSION_ID|THREAD_ID|CONVERSATION_ID|TRANSCRIPT_PATH|TRELLIS_DEVELOPER/.test(key))delete env[key];
 const run=(entry,args=[],extra={})=>spawnSync(python,[join(root,'.trellis/scripts',entry),...args],{cwd:root,env:{...env,...extra},encoding:'utf8'});
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',env,stdio:['ignore','pipe','pipe']}).trim();
 git('init','-q');git('config','user.name','Runtime Fixture');git('config','user.email','fixture@example.invalid');git('config','commit.gpgsign','false');git('config','core.quotePath','false');
 put('.gitignore','/.trellis/.runtime/\n/.trellis/.developer\n');
 const task=(name='own',overrides={})=>{const path='.trellis/tasks/'+name;put(path+'/task.json',{id:name,title:name,description:'Task description',status:'planning',children:[],...overrides});put(path+'/prd.md','Requirements');return path;};
 const pointer=(key,ref)=>put('.trellis/.runtime/sessions/'+key+'.json',{current_task:ref});
 const ok=(entry,args=[],extra={})=>{const r=run(entry,args,extra);assert.equal(r.status,0,r.stderr+'\n'+r.stdout);return r;};
 return {root,put,env,run,git,task,pointer,ok};
}
const start=(f,path)=>f.run('task.py',['start',path,'--allow-empty-context']);

test('active binds only its session without lifecycle effects, shares tasks and is idempotent',t=>{
 const f=fixture(t),path=f.task('shared'),other=f.task('other',{status:'in_progress'});
 f.put(path+'/implement.jsonl','');f.put(path+'/check.jsonl','');
 f.put('.trellis/config.yaml','hooks:\n  after_start:\n    - echo started >> hook-marker\n  after_deactivate:\n    - echo cleared >> hook-marker\n');
 const record=readFileSync(join(f.root,path,'task.json')),otherRecord=readFileSync(join(f.root,other,'task.json')),git=f.git('status','--porcelain');
 f.ok('task.py',['active',path],{TRELLIS_CONTEXT_ID:'foreign'});f.ok('task.py',['active',path],{TRELLIS_CONTEXT_ID:'pi-child-fixture'});
 const foreign=readFileSync(join(f.root,'.trellis/.runtime/sessions/foreign.json')),child=readFileSync(join(f.root,'.trellis/.runtime/sessions/pi-child-fixture.json'));
 f.ok('task.py',['active',path]);assert.equal(JSON.parse(f.ok('task.py',['current','--json']).stdout).current_task.dir,path);
 const own=readFileSync(join(f.root,'.trellis/.runtime/sessions/own.json'));
 assert.match(f.ok('task.py',['active','shared']).stdout,/Already active/);
 assert.deepEqual(readFileSync(join(f.root,'.trellis/.runtime/sessions/own.json')),own);
 f.ok('task.py',['active',join(f.root,other)]);
 assert.equal(JSON.parse(f.ok('task.py',['current','--json']).stdout).current_task.dir,other);
 assert.deepEqual(readFileSync(join(f.root,'.trellis/.runtime/sessions/foreign.json')),foreign);
 assert.deepEqual(readFileSync(join(f.root,'.trellis/.runtime/sessions/pi-child-fixture.json')),child);
 assert.deepEqual(readFileSync(join(f.root,path,'task.json')),record);assert.deepEqual(readFileSync(join(f.root,other,'task.json')),otherRecord);
 assert.equal(f.git('status','--porcelain'),git);assert.ok(!existsSync(join(f.root,'hook-marker')));assert.ok(!existsSync(join(f.root,'.trellis/workspace')));
 assert.deepEqual(readdirSync(join(f.root,'.trellis/.runtime')).sort(),['sessions']);
 assert.deepEqual(readdirSync(join(f.root,'.trellis/.runtime/sessions')).sort(),['foreign.json','own.json','pi-child-fixture.json']);
 assert.match(f.ok('task.py',['active','--help']).stdout,/Does not change task status or\s+branch,\s+run hooks, or affect other sessions/);
 assert.equal(f.run('task.py',['active',path,'--takeover']).status,2);
});

test('start without identity fails before status and hooks; invalid and nonexistent records refuse binding',t=>{
 const f=fixture(t), path=f.task();f.put('.trellis/config.yaml','hooks:\n  after_start:\n    - echo touched >> hook-marker\n');
 const before=readFileSync(join(f.root,path,'task.json'));assert.notEqual(f.run('task.py',['start',path,'--allow-empty-context'],{TRELLIS_CONTEXT_ID:''}).status,0);assert.deepEqual(readFileSync(join(f.root,path,'task.json')),before);assert.ok(!existsSync(join(f.root,'hook-marker')));
 f.put(path+'/task.json','broken');assert.notEqual(start(f,path).status,0);assert.ok(!existsSync(join(f.root,'.trellis/.runtime/sessions/own.json')));
 rmSync(join(f.root,path,'task.json'));assert.notEqual(start(f,path).status,0);assert.notEqual(start(f,'.trellis/tasks/absent').status,0);assert.ok(!existsSync(join(f.root,'hook-marker')));
});

test('archive commits only exact moved destination and source deletes, never child records or old archive artifacts',t=>{
 const f=fixture(t),path=f.task('parent'),child=f.task('child',{parent:'parent'});f.task('archive/1999-01/old');f.git('add','.');f.git('commit','-qm','baseline');
 f.ok('task.py',['archive',child,'--skip-branch-validation']);
 f.put('.trellis/tasks/archive/1999-01/old/dirty.md','unrelated old archive');f.put('staged.txt','preserve');f.git('add','staged.txt');
 f.ok('task.py',['archive',path,'--skip-branch-validation']);const committed=f.git('diff-tree','--no-commit-id','--name-only','-r','HEAD');assert.match(committed,/archive\/\d{4}-\d{2}\/parent/);assert.doesNotMatch(committed,/child|1999|dirty|staged/);assert.match(f.git('status','--porcelain'),/staged.txt/);assert.equal(f.git('ls-files',path),'');
});

test('parent links are child-only: create/add/remove never rewrite the parent and stored children are ignored',t=>{
 const f=fixture(t);f.ok('init_developer.py',['Dev']);const parent=f.task('parent',{children:['listed-only']});f.task('listed-only');
 const parentBytes=()=>readFileSync(join(f.root,parent,'task.json'));const before=parentBytes();
 const created=f.ok('task.py',['create','Child A','--description','A','--slug','child-a','--parent',parent,'--no-start']).stdout.trim().split('\n').at(-1);
 assert.equal(JSON.parse(readFileSync(join(f.root,created,'task.json'))).parent,'parent');assert.equal('children' in JSON.parse(readFileSync(join(f.root,created,'task.json'))),false);
 const other=f.task('other');f.ok('task.py',['add-subtask',parent,other]);assert.deepEqual(parentBytes(),before);
 f.task('archive/2000-01/done',{parent:'parent',status:'completed'});
 const name=created.split('/').at(-1),listed=JSON.parse(f.ok('task.py',['list','--json']).stdout);
 const row=(listed.tasks??listed).find(task=>(task.dir??task.name??'').endsWith('parent'));assert.deepEqual([...row.children].sort(),['done',name,'other'].sort());
 f.pointer('own',parent);assert.deepEqual([...JSON.parse(f.ok('task.py',['current','--json']).stdout).current_task.children].sort(),['done',name,'other'].sort());
 assert.match(f.ok('task.py',['list']).stdout,/\[1\/3 done\]/);
 assert.notEqual(f.run('task.py',['remove-subtask',parent,'.trellis/tasks/listed-only']).status,0);
 f.ok('task.py',['remove-subtask',parent,other]);assert.equal(JSON.parse(readFileSync(join(f.root,other,'task.json'))).parent,null);assert.deepEqual(parentBytes(),before);
 const legacy=f.task('legacy-parent',{children:['listed-child']}),listedChild=f.task('listed-child',{parent:'legacy-parent'}),legacyBefore=readFileSync(join(f.root,legacy,'task.json'));
 f.ok('task.py',['rename',listedChild,'renamed-child']);assert.deepEqual(readFileSync(join(f.root,legacy,'task.json')),legacyBefore);
});

test('parent archive is refused while any child is unarchived, then succeeds once children are archived',t=>{
 const f=fixture(t),parent=f.task('parent'),child=f.task('child',{parent:'parent'});f.git('add','.');f.git('commit','-qm','baseline');
 const snapshot=()=>[readFileSync(join(f.root,parent,'task.json')),readFileSync(join(f.root,child,'task.json'))];const before=snapshot();
 const r=f.run('task.py',['archive',parent,'--skip-branch-validation']);assert.notEqual(r.status,0);assert.match(r.stderr,/unarchived child tasks/);assert.match(r.stderr,/- child/);
 assert.deepEqual(snapshot(),before);assert.ok(existsSync(join(f.root,parent)));
 f.ok('task.py',['archive',child,'--skip-branch-validation']);f.ok('task.py',['archive',parent,'--skip-branch-validation']);assert.equal(existsSync(join(f.root,parent)),false);
});

test('children created for one parent on two branches merge without conflicts',t=>{
 const f=fixture(t);f.ok('init_developer.py',['Dev']);const parent=f.task('parent');f.git('add','.');f.git('commit','-qm','baseline');const base=f.git('rev-parse','--abbrev-ref','HEAD');
 for(const branch of ['feat-a','feat-b']){f.git('checkout','-q','-b',branch,base);f.ok('task.py',['create',`Child ${branch}`,'--description','d','--slug',branch,'--parent',parent,'--no-start']);f.git('add','.trellis/tasks');f.git('commit','-qm',branch);}
 f.git('checkout','-q',base);f.git('merge','-q','--no-edit','feat-a');f.git('merge','-q','--no-edit','feat-b');
 assert.equal(f.git('status','--porcelain'),'');f.pointer('own',parent);assert.equal(JSON.parse(f.ok('task.py',['current','--json']).stdout).current_task.children.length,2);
});

test('runtime baseline hashes, import closure, unchanged native move and Python 3.10 syntax are reproducible',()=>{
 const metadata=JSON.parse(readFileSync(resolve(pkg,'resources/runtime-baseline.json'),'utf8'));
 const digest=data=>createHash('sha256').update(data).digest('hex');
 for(const [name,entry] of Object.entries(metadata.files)){assert.equal(digest(readFileSync(resolve(pkg,'runtime',name))),entry.sha256,name);if(entry.origin==='trellis-0.6.16')assert.equal(entry.sourceSha256,metadata.upstream.sourceHashes[name]);}
 const body={schemaVersion:metadata.schemaVersion,files:Object.fromEntries(Object.keys(metadata.files).sort().map(name=>[name,metadata.files[name].sha256]))};
 const canonical=`{"files":${JSON.stringify(body.files)},"schemaVersion":${body.schemaVersion}}`;
 assert.equal(metadata.releaseId,'pi-trellis-runtime-v1-'+digest(canonical));
 assert.equal(Object.keys(metadata.upstream.sourceHashes).length,28);assert.equal(metadata.upstream.version,'0.6.16');assert.equal(metadata.pythonMinimum,'3.10');assert.ok(!existsSync(resolve(pkg,'python')));
 const r=spawnSync(python,['-B','-c',`import ast\nfrom pathlib import Path\nroot=Path('runtime')\nseen=set();pending=['task.py','get_context.py','init_developer.py','get_developer.py','common/__init__.py']\nwhile pending:\n name=pending.pop()\n if name in seen: continue\n seen.add(name)\n tree=ast.parse((root/name).read_text(),feature_version=(3,10))\n compile(tree,name,'exec')\n for n in ast.walk(tree):\n  if not isinstance(n,ast.ImportFrom): continue\n  module=n.module or ''\n  if n.level: module='common.'+module\n  if module=='common': module='common.__init__'\n  if module.startswith('common.'):\n   target=module.replace('.','/')+'.py'\n   assert (root/target).is_file(),target\n   pending.append(target)\nfor path in root.rglob('*.py'):\n ast.parse(path.read_text(),feature_version=(3,10))\n compile(path.read_text(),str(path),'exec')\nassert {p.relative_to(root).as_posix() for p in (root/'common').glob('*.py')} <= seen\nprint(len(seen))`],{cwd:pkg,encoding:'utf8'});assert.equal(r.status,0,r.stderr);assert.ok(Number(r.stdout)>=24);
 for(const path of ['resources/runtime-baseline.json','licenses/trellis-AGPL-3.0.txt','licenses/pi-trellis-MIT.txt'])assert.ok(existsSync(resolve(pkg,path)),path);
});

test('recorded native provenance keeps its historical source record and derived sources retain AGPL notices',()=>{
 const metadata=JSON.parse(readFileSync(resolve(pkg,'resources/runtime-baseline.json'),'utf8'));const digest=data=>createHash('sha256').update(data).digest('hex');
 for(const [name,row] of Object.entries(metadata.files)){
  const bytes=readFileSync(resolve(pkg,'runtime',name));
  if(row.origin==='pi-trellis' && row.sourcePath===null){
   assert.equal(row.sourceSha256,null);assert.equal(row.license,'MIT');assert.equal(digest(bytes),row.sha256,name);
  }else if(row.origin==='pi-trellis'){
   assert.match(row.sourceRevision,/^[0-9a-f]{40}$/,name);assert.match(row.sourcePath,/^python\//,name);assert.match(row.sourceSha256,/^[0-9a-f]{64}$/,name);
   assert.equal(digest(bytes),row.sha256,name);if(row.modified)assert.notEqual(row.sourceSha256,row.sha256,name);else assert.equal(row.sourceSha256,row.sha256,name);assert.equal(row.license,'MIT');
  }else{
   assert.equal(row.license,'AGPL-3.0-only',name);assert.match(bytes.toString(),/SPDX-License-Identifier: AGPL-3\.0-only/,name);
   if(row.origin==='trellis-0.6.16')assert.match(bytes.toString(),/Derived from @mindfoldhq\/trellis 0\.6\.16 \(Mindfold LLC\)/,name);
  }
 }
});

test('task directories carry an assignee suffix and slug lookups resolve the current developer task',t=>{
 const f=fixture(t);f.ok('init_developer.py',['Dev']);
 const create=(...args)=>f.ok('task.py',['create','Title','--description','d','--no-start',...args]).stdout.trim().split('\n').at(-1);
 const mine=create('--slug','login-fix');assert.match(mine,/^\.trellis\/tasks\/\d{2}-\d{2}-login-fix-dev$/);
 const record=JSON.parse(readFileSync(join(f.root,mine,'task.json')));assert.equal(record.id,'login-fix-dev');assert.equal(record.name,'login-fix-dev');assert.equal(record.assignee,'Dev');
 assert.match(create('--slug','login-fix','--assignee','Xiao Hong'),/-login-fix-xiao-hong$/);
 assert.match(create('--slug','already-dev'),/\d{2}-already-dev$/);
 assert.match(f.ok('task.py',['create','Derived Thing','--description','d','--no-start']).stdout.trim().split('\n').at(-1),/\d{2}-derived-thing-dev$/);
 const unicode=f.run('task.py',['create','Title','--description','d','--no-start','--slug','unicode','--assignee','小红']);assert.equal(unicode.status,0,unicode.stderr);assert.match(unicode.stdout.trim().split('\n').at(-1),/\d{2}-unicode$/);assert.match(unicode.stderr,/without an assignee suffix/);
 assert.notEqual(f.run('task.py',['create','Title','--description','d','--no-start','--slug','login-fix']).status,0);
 f.ok('task.py',['start','login-fix','--allow-empty-context']);assert.equal(JSON.parse(f.ok('task.py',['current','--json']).stdout).current_task.dir,mine);
 create('--slug','a-dup');create('--slug','b-dup');const both=f.run('task.py',['active','dup']);assert.notEqual(both.status,0);assert.match(both.stderr,/ambiguous/);
});

test('protected branches warn on create, skip branch recording and skip archive commits only when configured',t=>{
 const f=fixture(t);f.ok('init_developer.py',['Dev']);f.git('add','.');f.git('commit','-qm','baseline');const main=f.git('rev-parse','--abbrev-ref','HEAD');
 const create=slug=>f.run('task.py',['create','Title','--description','d','--no-start','--slug',slug]);
 const unconfigured=create('plain');assert.equal(unconfigured.status,0);assert.doesNotMatch(unconfigured.stderr,/protected/);
 const plain=unconfigured.stdout.trim().split('\n').at(-1);assert.doesNotMatch(f.ok('task.py',['start',plain,'--allow-empty-context']).stderr,/protected/);assert.equal(JSON.parse(readFileSync(join(f.root,plain,'task.json'))).branch,main);
 f.put('.trellis/config.yaml','protect_default_branch: true\n');
 const head=f.git('rev-parse','HEAD');f.git('update-ref','refs/remotes/origin/'+main,head);f.git('symbolic-ref','refs/remotes/origin/HEAD','refs/remotes/origin/'+main);
 const warned=create('guarded');assert.equal(warned.status,0);assert.match(warned.stderr,new RegExp(`current branch '${main}' is protected`));const guarded=warned.stdout.trim().split('\n').at(-1);
 const started=f.ok('task.py',['start',guarded,'--allow-empty-context']);assert.match(started.stderr,/protected branch; task branch not recorded/);assert.equal(JSON.parse(readFileSync(join(f.root,guarded,'task.json'))).branch,null);
 f.git('add','.');f.git('commit','-qm','tasks');const before=f.git('rev-parse','HEAD');
 const archived=f.ok('task.py',['archive',guarded,'--skip-branch-validation']);assert.match(archived.stderr,/protected branch .* skipping git stage\/commit/);assert.equal(f.git('rev-parse','HEAD'),before);assert.ok(f.git('status','--porcelain').includes('archive/'));
 f.git('add','-A');f.git('commit','-qm','manual');f.git('checkout','-q','-b','feature/x');assert.doesNotMatch(create('feature').stderr,/protected/);
 f.put('.trellis/config.yaml','protected_branches:\n  - feature/*\n');assert.match(create('glob').stderr,/'feature\/x' is protected/);
 f.put('.trellis/config.yaml','protected_branches: feature/x\nprotect_default_branch: maybe\n');const invalid=create('invalid');assert.equal(invalid.status,0);assert.match(invalid.stderr,/ignoring `protected_branches`/);assert.match(invalid.stderr,/invalid protect_default_branch/);assert.doesNotMatch(invalid.stderr,/is protected/);
 f.git('symbolic-ref','--delete','refs/remotes/origin/HEAD');f.git('checkout','-q',main);f.put('.trellis/config.yaml','protect_default_branch: true\n');const unknown=create('unknown');assert.match(unknown.stderr,/default branch is unknown locally/);assert.doesNotMatch(unknown.stderr,/is protected;/);
 f.git('checkout','-q','--detach');f.put('.trellis/config.yaml','protected_branches:\n  - "*"\n');assert.doesNotMatch(create('detached').stderr,/is protected/);
});

test('actual create/start/current/deactivate lifecycle and malformed hooks remain observable without global trellis',t=>{
 const f=fixture(t);f.ok('init_developer.py',['Dev']);f.put('.pi/settings.json','{}');f.put('.trellis/config.yaml','hooks:\n  after_start:\n    - printf "%s\\n" "$TASK_JSON_PATH" >> hook-paths\n  after_deactivate: invalid scalar\n');
 const created=f.ok('task.py',['create','Lifecycle','--description','Actual CLI lifecycle','--slug','lifecycle','--no-start']);const path=created.stdout.trim().split('\n').at(-1);
 assert.match(path,/^\.trellis\/tasks\/\d{2}-\d{2}-lifecycle-dev$/);assert.ok(existsSync(join(f.root,path,'implement.jsonl')));assert.ok(!existsSync(join(f.root,'.trellis/.runtime/sessions/own.json')));
 assert.notEqual(f.run('task.py',['start',path]).status,0);f.put(path+'/implement.jsonl',JSON.stringify({file:path+'/prd.md'})+'\n');f.put(path+'/check.jsonl',JSON.stringify({file:path+'/prd.md'})+'\n');f.ok('task.py',['validate',path]);f.ok('task.py',['start',path]);
 assert.equal(JSON.parse(f.ok('task.py',['current','--json']).stdout).current_task.status,'in_progress');assert.equal(realpathSync(readFileSync(join(f.root,'hook-paths'),'utf8').trim()),realpathSync(join(f.root,path,'task.json')));
 const finish=f.ok('task.py',['deactivate']);assert.match(finish.stderr,/ignoring hook.*after_deactivate/);assert.ok(!existsSync(join(f.root,'.trellis/.runtime/sessions/own.json')));
});
