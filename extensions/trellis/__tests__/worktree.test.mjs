import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { detectLegacyRuntime } from '../lib/legacy-runtime.ts';
import { acquireRuntimeLock } from '../lib/runtime-files.ts';

function fixture(t){const root=mkdtempSync(join(tmpdir(),'pi-legacy-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const put=(path,data)=>{mkdirSync(join(root,path,'..'),{recursive:true});writeFileSync(join(root,path),data);};return {root,put};}

test('legacy diagnostic inventories v2 records and recommends preview/confirm cleanup',t=>{
 const f=fixture(t);assert.equal(detectLegacyRuntime(f.root),undefined);
 f.put('.trellis/.runtime/worktree-marker.json','{}');f.put('.trellis/.runtime/pi-trellis/binding.json','{}');f.put('.trellis/.runtime/pi-trellis/bindings/a.json','{}');f.put('.trellis/.runtime/pi-trellis/executions/b/c.json','{}');f.put('.trellis/.runtime/pi-trellis/source-executions/keep.json','{}');
 const legacy=detectLegacyRuntime(f.root);assert.equal(legacy.paths.length,4);assert.match(legacy.message,/cleanup-legacy/);assert.match(legacy.message,/--confirm/);assert.ok(legacy.paths.every(path=>path.startsWith('.trellis/.runtime/')));assert.ok(!legacy.paths.some(path=>path.includes('source-executions')));
});

test('legacy diagnostic refuses symlinked records',t=>{
 const f=fixture(t),outside=join(f.root,'outside');writeFileSync(outside,'preserve');mkdirSync(join(f.root,'.trellis/.runtime'),{recursive:true});symlinkSync(outside,join(f.root,'.trellis/.runtime/worktree-marker.json'));
 assert.throws(()=>detectLegacyRuntime(f.root),/Unsafe legacy runtime/);assert.equal(readFileSync(outside,'utf8'),'preserve');
});

test('checkout runtime lock is exclusive and releases without touching source-executions',t=>{
 const f=fixture(t);f.put('.trellis/.runtime/pi-trellis/source-executions/keep.json','{}');const release=acquireRuntimeLock(f.root);
 try{assert.throws(()=>acquireRuntimeLock(f.root),/locked/);}finally{release();}
 assert.ok(existsSync(join(f.root,'.trellis/.runtime/pi-trellis/source-executions/keep.json')));assert.doesNotThrow(()=>acquireRuntimeLock(f.root)());
});
