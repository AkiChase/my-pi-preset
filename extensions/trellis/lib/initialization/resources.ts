import { closeSync, fchmodSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { checkedPath, defaultTemplates, digest, packageResources, packageRoot, packageSkills, runtimeBaseline, normalizeManifest, validateOperationEnvelope, validateSkillRecords, verifyRuntime, type InstalledManifest } from "./engine.ts";
import { reviewSkills } from "./skills.ts";
import { detectLegacyRuntime, removeLegacyRuntime } from "../legacy-runtime.ts";
import { PRESERVED_ROOT_BLOCK_STATES, ROOT_BLOCKS, reviewRootBlocks, skipRootBlockForTemplate } from "./root-blocks.ts";

const MANIFEST = ".trellis/.pi-trellis.json";
const OPERATION = ".trellis/.runtime/init-operation.json";
const LOCK = ".trellis/.runtime/init.lock";
const RESOURCE_BACKUPS = ".trellis/.runtime/resource-backups";
/** Known files/templates removed from newer package releases; older manifests may retire them cleanly on Update resources. */
export const RETIRED_MANAGED_FILES: Record<string, { kind: "runtime"; source: string }> = {
 ".trellis/scripts/add_session.py": { kind: "runtime", source: "runtime/add_session.py" },
};
export const RETIRED_TEMPLATES: Record<string, { source: string }> = {
 ".trellis/workspace/index.md": { source: "templates/workspace-index.md" },
};
type Stamp = { sha256: string };
export interface ResourceReport { root: string; installed: string; available: string; rows: { path: string; state: string }[]; conflicts: string[] }
/** `backup`: the whole original file is copied under `.trellis/.runtime/resource-backups/` before replacement. */
interface Change { path: string; data?: Buffer; remove?: true; before: Stamp | null; backup?: boolean }
/** `unchanged`: publishing would not alter files or manifest (e.g. no schema 4 upgrade pending). */
export interface ResourcePlan { report: ResourceReport; mode: "update" | "repair"; changes: Change[]; legacyRuntime?: string[]; manifest: InstalledManifest; original: string; unchanged: boolean }
export function read(root: string, path: string): Buffer | undefined {
 const p = checkedPath(root, path);
 try { const s = lstatSync(p); if (!s.isFile() || s.size > 4 * 1024 * 1024) throw new Error(`Invalid resource file: ${path}`); return readFileSync(p); }
 catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; }
}
export function stamp(root: string, path: string): Stamp | null { const b = read(root,path); return b ? { sha256:digest(b) } : null; }
/** Bytes plus a fingerprint of exactly those bytes, so derived output and its publication guard agree. */
export function readStamped(root: string, path: string): (Stamp & { data: Buffer }) | undefined { const data = read(root,path); return data ? { data, sha256:digest(data) } : undefined; }
export function equal(a: Stamp | null,b: Stamp | null): boolean { return a?.sha256 === b?.sha256; }
function oldManifest(root: string): { manifest: InstalledManifest; raw: Buffer } {
 const raw=read(root,MANIFEST); if (!raw) throw new Error("No managed project manifest. General migration is not available. Initialize a new project first.");
 const m=normalizeManifest(JSON.parse(raw.toString()));
 const expected=packageResources(), templates=defaultTemplates();
 // Older releases may lack package-added rows; unknown or current-release gaps stay unsupported.
 try { validateSkillRecords(m.skills,packageSkills()); } catch(e) { throw new Error(`Unsupported resource inventory; explicit reconciliation is required: ${e instanceof Error?e.message:String(e)}`); }
 const older = m.runtimeReleaseId !== runtimeBaseline().releaseId;
 const added=Object.keys(expected).filter(path=>!Object.hasOwn(m.files,path));
 const unknownFile=Object.keys(m.files).some(path=>!Object.hasOwn(expected,path)&&!(older&&Object.hasOwn(RETIRED_MANAGED_FILES,path)));
 const missingTemplate=Object.keys(templates).some(path=>!Object.hasOwn(m.templates,path));
 const unknownTemplate=Object.keys(m.templates).some(path=>!Object.hasOwn(templates,path)&&!(older&&Object.hasOwn(RETIRED_TEMPLATES,path)));
 if (unknownFile || (added.length && !older) || missingTemplate || unknownTemplate) throw new Error("Unsupported resource inventory; explicit reconciliation is required");
 for(const [path,r] of Object.entries(m.files)) {
  const e=expected[path]??RETIRED_MANAGED_FILES[path]; if(r.source!==e.source || r.kind!==e.kind) throw new Error(`Invalid resource ownership: ${path}`);
 }
 for(const [path,r] of Object.entries(m.templates)) {
  const e=templates[path]??RETIRED_TEMPLATES[path]; if(r.origin==="package-default" && r.source!==e.source) throw new Error(`Invalid template source: ${path}`);
 }
 const op=read(root,OPERATION); if(op) {
  const record:unknown=JSON.parse(op.toString()); validateOperationEnvelope(record,root);
  if(record.status!=="complete") throw new Error("Initialization is incomplete; finish or inspect it before updating resources");
 }
 return {manifest:m,raw};
}
export function resourcePlan(rootInput: string, mode: "update" | "repair"): ResourcePlan {
 if (mode!=="update" && mode!=="repair") throw new Error("Invalid resource operation");
 const root=realpathSync(rootInput); if(root===realpathSync(homedir())) throw new Error("Project directory required, not HOME");
 const {manifest:old,raw}=oldManifest(root);const expected=packageResources(),defaults=defaultTemplates();
 const report:ResourceReport={root,installed:old.runtimeReleaseId,available:runtimeBaseline().releaseId,rows:[],conflicts:[]};
 const changes:Change[]=[],next:InstalledManifest=JSON.parse(JSON.stringify(old));
 const templateHandled=new Set<string>();
 for(const [path,want] of Object.entries(expected)) {
  const prior=old.files[path],actual=stamp(root,path);
  if(actual && equal(actual,want)) { report.rows.push({path,state:"Current"});next.files[path]=want;continue; }
  if(actual && !equal(actual,prior)) { report.rows.push({path,state:"Modified — preserved"});report.conflicts.push(path);continue; }
  if(mode==="repair" && actual) {report.rows.push({path,state:"Update available"});continue;}
  const data=readFileSync(checkedPath(packageRoot,want.source));
  if(digest(data)!==want.sha256) throw new Error(`Package hash mismatch: ${path}`);
  changes.push({path,data,before:actual});next.files[path]=want;report.rows.push({path,state:actual?"Safe update":"Missing — will restore"});
 }
 for(const [path,want] of Object.entries(defaults)) {
  const prior=old.templates[path],actual=stamp(root,path);
  if(prior.origin==="preserved-project" || actual && !equal(actual,{sha256:prior.sha256!})) {report.rows.push({path,state:"User document — preserved"});if(prior.origin==="package-default")next.templates[path]={origin:"preserved-project",sha256:actual!.sha256,source:{kind:"project-snapshot",revision:null}};continue;}
  if(actual && equal(actual,want)) {report.rows.push({path,state:"Current template"});next.templates[path]=want;templateHandled.add(path);continue;}
  if(mode==="repair" && actual) {report.rows.push({path,state:"Template update available"});continue;}
  const data=readFileSync(checkedPath(packageRoot,want.source));
  changes.push({path,data,before:actual});next.templates[path]=want;templateHandled.add(path);report.rows.push({path,state:actual?"Safe template update":"Missing template — will restore"});
 }
 for(const [path,prior] of Object.entries(old.files)) {
  if(!Object.hasOwn(RETIRED_MANAGED_FILES,path)) continue;
  delete next.files[path];
  const actual=stamp(root,path);
  if(!actual) { report.rows.push({path,state:"Retired — manifest entry removed"}); continue; }
  if(!equal(actual,prior)) { report.rows.push({path,state:"Retired (modified) — preserved"}); report.conflicts.push(path); continue; }
  if(mode==="repair") { report.rows.push({path,state:"Retired — update available"}); continue; }
  changes.push({path,remove:true,before:actual}); report.rows.push({path,state:"Retired — will remove"});
 }
 for(const path of Object.keys(old.templates)) {
  if(!Object.hasOwn(RETIRED_TEMPLATES,path)) continue;
  delete next.templates[path];
  report.rows.push({path,state:"Retired template — preserved on disk"});
 }
 const skills=packageSkills(),review=reviewSkills(root,old.skills??{},skills,path=>stamp(root,path),{repair:mode==="repair"});
 const skipBlocks=new Set(ROOT_BLOCKS.map(({path})=>path).filter(path=>path===".trellis/config.yaml"&&(templateHandled.has(path)||skipRootBlockForTemplate(path,next.templates[path],stamp(root,path)))));
 report.rows.push(...review.rows);report.conflicts.push(...review.conflicts);
 for(const c of review.changes){
  const data=readFileSync(checkedPath(packageRoot,c.record.source));
  if(digest(data)!==c.record.sha256) throw new Error(`Package hash mismatch: ${c.path}`);
  changes.push({path:c.path,data,before:c.before});
 }
 next.schemaVersion=4;next.skills=review.next;
 // Root blocks are package-owned and not recorded in the manifest: compare with the current template.
 for(const block of reviewRootBlocks(path=>readStamped(root,path),undefined,skipBlocks)){
  if(PRESERVED_ROOT_BLOCK_STATES.includes(block.state)){report.rows.push({path:block.path,state:block.state});report.conflicts.push(block.path);continue;}
  if(block.state==="Current block"||!block.next){report.rows.push({path:block.path,state:block.state});continue;}
  if(mode==="repair"){report.rows.push({path:block.path,state:"Block update available"});continue;}
  if(block.before && next.templates[block.path]?.origin==="preserved-project") next.templates[block.path]={origin:"preserved-project",sha256:digest(block.next),source:{kind:"project-snapshot",revision:null}};
  changes.push({path:block.path,data:block.next,before:block.before,backup:!!block.before});
  report.rows.push({path:block.path,state:block.state==="Block update"?"Block update — backup and replace":block.before?"Missing block — backup and restore":block.state});
 }
 const legacy=detectLegacyRuntime(root);
 const legacyRuntime=mode==="update"&&legacy?legacy.paths:undefined;
 if(legacy) {
  for(const path of legacy.paths) report.rows.push({path,state:mode==="update"?"Legacy runtime — will remove":"Legacy runtime — update available"});
 }
 if(Object.entries(expected).every(([p,r])=>equal(next.files[p],r))) next.runtimeReleaseId=report.available;
 return {report,mode,changes,...(legacyRuntime?.length?{legacyRuntime}:{}),manifest:next,original:digest(raw),unchanged:!changes.length&&!(legacyRuntime?.length)&&JSON.stringify(next)===JSON.stringify(JSON.parse(raw.toString()))};
}
export function resourceStatus(root:string):string {
 try { const {report}=resourcePlan(root,"update");return ["Project resource health",`Project: ${report.root}`,`Installed runtime: ${report.installed}`,`Available runtime: ${report.available}`,`Runtime version: ${report.installed===report.available?"Current":"Update available"}`, `Developer: ${(()=>{try{return read(report.root,".trellis/.developer")?.toString().split(/\r?\n/).find(l=>l.startsWith("name="))?.slice(5) ?? "Not set";}catch{return "Invalid identity";}})()}`,"",...report.rows.map(r=>`${r.state}: ${r.path}`)].join("\n"); }
 catch(e){return `Project resource health\n${String(e)}\nNo resources changed.`;}
}
export function atomicFile(root: string, path: string, data: Buffer, mode: number, before: Stamp | null): void {
 const target = checkedPath(root, path);
 if (!equal(stamp(root, path), before)) throw new Error(`Concurrent change preserved: ${path}`);
 mkdirSync(dirname(target), { recursive: true }); checkedPath(root, path);
 const tmp = target + "." + randomUUID() + ".update-tmp";
 let fd: number | undefined;
 try {
  fd = openSync(tmp, "wx", mode); writeFileSync(fd, data); fchmodSync(fd, mode); closeSync(fd); fd = undefined;
  checkedPath(root, path);
  if (!equal(stamp(root, path), before)) throw new Error(`Concurrent change preserved: ${path}`);
  renameSync(tmp, target);
 } finally {
  if (fd !== undefined) closeSync(fd);
  try { unlinkSync(tmp); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
 }
}
/** Returns the backup directory when managed root blocks replaced existing files; no automatic rollback. */
export function applyResourcePlan(value:ResourcePlan):string|undefined {
 if(value.mode!=="update" && value.mode!=="repair")throw new Error("Invalid resource operation");
 const fresh=resourcePlan(value.report.root,value.mode);
 const signature=(p:ResourcePlan)=>digest(JSON.stringify({original:p.original,mode:p.mode,changes:p.changes.map(c=>({...c,data:c.data?c.data.toString("base64"):null})),legacyRuntime:p.legacyRuntime??[],manifest:p.manifest}));
 if(signature(fresh)!==signature(value)) throw new Error("Project or package changed since preview; review again");
 if(fresh.report.conflicts.length) throw new Error(`Modified managed files preserved; resolve conflicts before updating: ${fresh.report.conflicts.join(", ")}`);
 const root=fresh.report.root,lock=checkedPath(root,LOCK);mkdirSync(dirname(lock),{recursive:true});const fd=openSync(lock,"wx",0o600);closeSync(fd);
 const atomic=(path:string,data:Buffer,mode:number,before:Stamp|null)=>atomicFile(root,path,data,mode,before);
 let backup:string|undefined;
 try {
  if(signature(resourcePlan(root,value.mode))!==signature(fresh))throw new Error("Resources changed before publication; review again");
  if(fresh.unchanged) return undefined;
  const manifestBefore=stamp(root,MANIFEST);
  if(digest(read(root,MANIFEST)!)!==fresh.original)throw new Error("Manifest changed since preview");
  // Complete every backup before replacing any file; a backed-up original must still match its preview stamp.
  const originals=fresh.changes.filter(c=>c.backup&&c.before);
  if(originals.length){
   backup=`${RESOURCE_BACKUPS}/${randomUUID()}`;
   const backupPath=checkedPath(root,backup);mkdirSync(dirname(backupPath),{recursive:true});checkedPath(root,backup);mkdirSync(backupPath,{mode:0o700});
   for(const c of originals){const data=read(root,c.path);if(!data||!equal(stamp(root,c.path),c.before)||digest(data)!==c.before!.sha256)throw new Error(`Concurrent change preserved: ${c.path}`);atomic(`${backup}/${c.path}`,data,0o600,null);}
  }
  for(const c of fresh.changes) {
   if(c.remove) {
    if(!equal(stamp(root,c.path),c.before)) throw new Error(`Concurrent change preserved: ${c.path}`);
    unlinkSync(checkedPath(root,c.path));
   } else atomic(c.path,c.data!,0o644,c.before);
  }
  // A completed init audit record describes the previous release; it grants no update authority.
  // Retain it as history, outside the initializer's live recovery record.
  const op=read(root,OPERATION);if(op){const archive=".trellis/.runtime/init-completed-"+digest(op)+".json";if(!read(root,archive))atomic(archive,op,0o600,null);if(!read(root,OPERATION)?.equals(op))throw new Error("Initialization record changed");unlinkSync(checkedPath(root,OPERATION));}
  atomic(MANIFEST,Buffer.from(JSON.stringify(fresh.manifest,null,2)+"\n"),0o644,manifestBefore);
  if(fresh.legacyRuntime?.length) removeLegacyRuntime(root,fresh.legacyRuntime);
  return backup;
 } catch(error) {
  if(backup)throw new Error(`${String(error)}\nResource backup: ${backup}. Partial files are preserved; no automatic rollback.`);
  throw error;
 } finally {unlinkSync(lock);}
}

export type TemplateScope = "workflow" | "spec" | "both";
export interface TemplatePlan {
 root: string;
 scope: TemplateScope;
 rows: { path: string; state: "Replace" | "Create" | "Same" }[];
 changes: Change[];
 guards: Record<string, Stamp | null>;
 manifest: InstalledManifest;
 operation: Stamp | null;
 original: string;
}
const TEMPLATE_PATHS = [
 ".trellis/workflow.md",
 ".trellis/spec/index.md",
 ".trellis/spec/guides/index.md",
 ".trellis/spec/guides/code-reuse-thinking-guide.md",
 ".trellis/spec/guides/cross-layer-thinking-guide.md",
];
/** Explicit adoption, unlike resource update: user documents may be replaced after confirmation. */
export function templatePlan(rootInput: string, scope: TemplateScope): TemplatePlan {
 if (!["workflow", "spec", "both"].includes(scope)) throw new Error("Invalid template scope");
 const base = resourcePlan(rootInput, "update"), root = base.report.root;
 if (!verifyRuntime(root)) throw new Error("Supported runtime required before applying a template");
 const { manifest: old, raw } = oldManifest(root), expected = packageResources();
 if (old.runtimeReleaseId !== runtimeBaseline().releaseId || Object.entries(expected).some(([path, want]) =>
  want.kind === "runtime" && (!equal(stamp(root, path), want) || Object.keys(want).some(key => old.files[path][key as keyof typeof want] !== want[key as keyof typeof want])))) {
  throw new Error("Run Update resources before Apply template; a current, unmodified runtime is required");
 }
 const defaults = defaultTemplates(), manifest: InstalledManifest = JSON.parse(JSON.stringify(old));
 const rows: TemplatePlan["rows"] = [], changes: Change[] = [], guards: TemplatePlan["guards"] = {};
 for (const path of TEMPLATE_PATHS.filter(p => scope === "both" || (scope === "workflow" ? p === TEMPLATE_PATHS[0] : p !== TEMPLATE_PATHS[0]))) {
  const want = defaults[path], actual = stamp(root, path), data = readFileSync(checkedPath(packageRoot, want.source));
  if (digest(data) !== want.sha256) throw new Error(`Package template hash mismatch: ${path}`);
  guards[path] = actual;
  const state = equal(actual, want) ? "Same" : actual ? "Replace" : "Create";
  rows.push({ path, state });
  if (state !== "Same") changes.push({ path, data, before: actual });
  manifest.templates[path] = want;
 }
 return { root, scope, rows, changes, guards, manifest, operation: stamp(root, OPERATION), original: digest(raw) };
}
function templateSignature(value: TemplatePlan): string {
 return digest(JSON.stringify({ ...value, changes: value.changes.map(c => ({ ...c, data: c.data ? c.data.toString("base64") : null })) }));
}
/** No automatic rollback: backups precede every replacement and survive partial publication. */
export function applyTemplatePlan(value: TemplatePlan, options: { afterWrite?: (path: string) => void } = {}): string | undefined {
 const fresh = templatePlan(value.root, value.scope);
 if (templateSignature(fresh) !== templateSignature(value)) throw new Error("Project or package changed since template preview; review again");
 const root = fresh.root, manifestData = Buffer.from(JSON.stringify(fresh.manifest, null, 2) + "\n");
 if (!fresh.changes.length && read(root, MANIFEST)!.equals(manifestData)) return undefined;
 const lock = checkedPath(root, LOCK);
 mkdirSync(dirname(lock), { recursive: true }); checkedPath(root, LOCK);
 const fd = openSync(lock, "wx", 0o600); closeSync(fd);
 let backup: string | undefined;
 try {
  if (templateSignature(templatePlan(root, fresh.scope)) !== templateSignature(fresh)) throw new Error("Resources changed before template publication; review again");
  const manifestBefore = stamp(root, MANIFEST);
  // Include original provenance so the backup remains useful even after a manifest change.
  const originals = [...fresh.changes.filter(c => c.before).map(c => c.path), MANIFEST];
  backup = `.trellis/.runtime/template-backups/${randomUUID()}`;
  const backupPath = checkedPath(root, backup);
  mkdirSync(dirname(backupPath), { recursive: true }); checkedPath(root, backup);
  mkdirSync(backupPath, { mode: 0o700 });
  for (const path of originals) {
   const data = read(root, path)!;
   const before = path === MANIFEST ? manifestBefore : fresh.guards[path];
   if (!equal(stamp(root, path), before) || digest(data) !== before!.sha256) throw new Error(`Concurrent change preserved: ${path}`);
   atomicFile(root, `${backup}/${path}`, data, 0o600, null);
  }
  // Complete all backups before replacing any document.
  if (templateSignature(templatePlan(root, fresh.scope)) !== templateSignature(fresh)) throw new Error("Resources changed during template backup; review again");
  for (const change of fresh.changes) {
   atomicFile(root, change.path, change.data!, 0o644, change.before);
   options.afterWrite?.(change.path);
  }
  const final = templatePlan(root, fresh.scope);
  if (final.original !== fresh.original || !equal(final.operation, fresh.operation) || JSON.stringify(final.manifest) !== JSON.stringify(fresh.manifest)) {
   throw new Error("Project or package changed during template publication; original manifest preserved");
  }
  for (const row of fresh.rows) {
   if (!equal(stamp(root, row.path), fresh.manifest.templates[row.path] as Stamp)) throw new Error(`Template output changed before manifest publication: ${row.path}`);
  }
  atomicFile(root, MANIFEST, manifestData, 0o644, manifestBefore);
  return backup;
 } catch (error) {
  throw new Error(`${String(error)}${backup ? `\nTemplate backup: ${backup}. Partial files are preserved; no automatic rollback.` : ""}`);
 } finally { unlinkSync(checkedPath(root, LOCK)); }
}
