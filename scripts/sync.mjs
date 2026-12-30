#!/usr/bin/env node
// Reconcile this machine with the preset declared in pi-preset.json.
//
// Five domains, each selected independently:
//
//   packages     -> `pi install` / `pi update` / `pi remove`
//   settings     -> <agent-dir>/settings.json
//   keybindings  -> <agent-dir>/keybindings.json
//   files        -> <agent-dir>/<name>.json, one per extension that reads one
//   extensions   -> direct entries under <agent-dir>/extensions/
//
// A selected domain is owned completely by the manifest: whatever it does not
// declare is removed, except the "preserve" lists and the keys pi maintains
// itself. An unselected domain is never read or written.
//
// Usage:
//   node scripts/sync.mjs [--manifest <path>] [--dev] [--sync <domains>] [--dry-run]

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const UNPINNED = new Set(["", "*", "latest"]);
const ANSI = /\u001B\[[0-9;]*m/g;
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;

const DOMAINS = ["packages", "settings", "keybindings", "files", "extensions"];
const SELF_IDENTITY = "npm:@akichase/my-pi-preset";
const SELF_PACKAGE_NAME = SELF_IDENTITY.slice("npm:".length);

// pi owns these keys in settings.json: `packages` is maintained by
// `pi install` / `pi remove`; `lastChangelogVersion` and
// `extensionChangelogVersions` record which changelogs pi has shown. They can
// be neither declared nor pruned.
const PI_OWNED_SETTINGS = new Set(["packages", "lastChangelogVersion", "extensionChangelogVersions"]);
const MANIFEST_FIELDS = new Set(["packages", "settings", "keybindings", "files", "preserve"]);

// The `files` domain writes extension config files in the agent directory, so
// it must be a plain file name there -- no directory part, no traversal.
// `~/.config/...` configs (rpiv-ask-user-question) are deliberately out of
// scope: a second root would need its own XDG resolution.
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/;
const DIRECT_EXTENSION_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DIRECT_EXTENSION_FILE = /\.(?:ts|js)$/;

// Files `files` must not touch, each for its own reason:
//   settings.json / keybindings.json  have their own domain
//   auth.json                         credentials, and pi refreshes OAuth tokens
//                                     in place, so a synced copy goes stale
//   trust.json / models-store.json    pi's own per-machine state
// models.json is manageable: it is reached only when a manifest or profile
// declares it. pi-cache-optimizer's interactive `fix` may still rewrite it, and
// the next sync then restores the declared content.
const UNMANAGEABLE_FILES = new Map([
  ["settings.json", 'use the "settings" domain'],
  ["keybindings.json", 'use the "keybindings" domain'],
  ["auth.json", "holds credentials"],
  ["trust.json", "is pi's per-machine state"],
  ["models-store.json", "is pi's per-machine state"],
]);

function resolveAgentDir() {
  return process.env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
}

// pi installs packages through its configured npm command; pnpm discovers a
// workspace from its working directory. Run from a checkout (or any pnpm
// project), it records <agent-dir>/npm as an importer in that project's
// lockfile. pi therefore runs from the agent directory, or home before the
// agent directory exists, whatever directory the installer was started from.
function resolvePiCwd() {
  const agentDir = resolveAgentDir();
  return existsSync(agentDir) ? agentDir : homedir();
}

// A tool shim (a terminal app's launcher, for example) can sit earlier on PATH
// than pi itself and hijack these calls. Prefer an explicit path when one is
// known, so package commands always reach the real pi.
function resolvePiCommand() {
  const fromEnv = process.env.PI_BIN?.trim();
  if (fromEnv) return fromEnv;

  const managed = join(resolveAgentDir(), "bin", "pi");
  if (existsSync(managed)) return managed;

  return "pi";
}

const PI = resolvePiCommand();
const NPM_SOURCE = /^npm:(.+)$/;
const GIT_SOURCE = /^(git:|https:\/\/|ssh:\/\/|git:\/\/)/;

function fail(message) {
  console.error(`  ! ${message}`);
  process.exit(1);
}

// Progress goes to stderr so `--dry-run` output stays pipeable on stdout.
let stepNumber = 0;
function step(message, total) {
  stepNumber += 1;
  console.error(total ? `[${stepNumber}/${total}] ${message}` : `[${stepNumber}] ${message}`);
}

function info(message) {
  console.error(`  ${message}`);
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// JSON.parse quotes the text around a syntax error, and these files can hold
// credentials (models.json, a profile's secret file). Keep the position only.
function jsonErrorDetail(error) {
  return String(error.message).replace(/,?\s*(?:\.\.\.)?"[\s\S]*"(?:\.\.\.)?\s+is not valid JSON$/, " (excerpt hidden)");
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
}

// ---------------------------------------------------------------------------
// Key paths
//
// A settings path is a list of segments. The dotted string form is just a
// convenience: some real setting keys contain dots (`modelThinkingLevels` is
// keyed by `provider/model-4.1`), so those must be written as an explicit
// segment array instead.
// ---------------------------------------------------------------------------

function splitPath(value, label) {
  if (Array.isArray(value)) {
    if (value.length === 0 || !value.every((segment) => typeof segment === "string" && segment.length > 0)) {
      fail(`${label} must be a non-empty array of non-empty strings`);
    }
    return value;
  }
  if (typeof value !== "string" || value.length === 0) {
    fail(`${label} must be a key path, either "a.b" or ["a", "b"]`);
  }
  const segments = value.split(".");
  if (segments.some((segment) => segment.length === 0)) fail(`${label} has an empty path segment: "${value}"`);
  return segments;
}

function formatPath(segments) {
  return segments.join(".");
}

function isPrefix(shorter, longer) {
  return shorter.length <= longer.length && shorter.every((segment, index) => segment === longer[index]);
}

function overlaps(a, b) {
  return isPrefix(a, b) || isPrefix(b, a);
}

function getPath(root, segments) {
  let node = root;
  for (const segment of segments) {
    if (!isPlainObject(node) || !Object.hasOwn(node, segment)) return { found: false, value: undefined };
    node = node[segment];
  }
  return { found: true, value: node };
}

function setPath(root, segments, value) {
  let node = root;
  for (const segment of segments.slice(0, -1)) {
    // A scalar standing where an object is needed is replaced, which is what
    // declaring a deeper path under it asks for.
    if (!isPlainObject(node[segment])) node[segment] = {};
    node = node[segment];
  }
  node[segments[segments.length - 1]] = value;
}

function unsetPath(root, segments) {
  const chain = [];
  let node = root;
  for (const segment of segments.slice(0, -1)) {
    if (!isPlainObject(node) || !Object.hasOwn(node, segment)) return false;
    chain.push([node, segment]);
    node = node[segment];
  }
  const last = segments[segments.length - 1];
  if (!isPlainObject(node) || !Object.hasOwn(node, last)) return false;
  delete node[last];
  // A section left empty by the removal is removed too, so pruning does not
  // leave `"retry": {}` behind.
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const [parent, key] = chain[index];
    if (isPlainObject(parent[key]) && Object.keys(parent[key]).length === 0) delete parent[key];
    else break;
  }
  return true;
}

// Walk to the leaves. Arrays and scalars are leaves, so they are always
// replaced whole. `emptyObjectsAreLeaves` is on for the machine's file, where a
// leftover empty section is something prune should clean up, and off for the
// manifest, where `"retry": {}` declares nothing.
export function leafEntries(root, { emptyObjectsAreLeaves }) {
  const entries = [];
  const walk = (node, prefix) => {
    for (const [key, value] of Object.entries(node)) {
      const path = [...prefix, key];
      if (isPlainObject(value) && (Object.keys(value).length > 0 || !emptyObjectsAreLeaves)) walk(value, path);
      else entries.push({ path, value });
    }
  };
  walk(root, []);
  return entries;
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

function loadJsonObject(path, label) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    fail(`cannot read ${label} ${path}: ${error.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch (error) {
    fail(`${label} ${path} is not valid JSON: ${jsonErrorDetail(error)}`);
  }
  if (!isPlainObject(parsed)) fail(`${label} ${path} must contain a JSON object`);
  return parsed;
}

function checkTopLevel(parsed, label) {
  for (const key of Object.keys(parsed)) {
    if (!MANIFEST_FIELDS.has(key)) {
      fail(`${label} has unknown field "${key}"; use ${[...MANIFEST_FIELDS].join(", ")}`);
    }
  }
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

// Profile objects override the preset leaf by leaf: plain objects on both sides
// are merged, anything else (scalar, array, null) replaces the preset value.
function mergeLeaves(base, overlay) {
  const result = isPlainObject(base) ? clone(base) : {};
  for (const [key, value] of Object.entries(overlay)) {
    result[key] = isPlainObject(value) && isPlainObject(result[key]) ? mergeLeaves(result[key], value) : clone(value);
  }
  return result;
}

// Remove every leaf of `block` that overlaps `path`, so a profile `preserve`
// entry takes that key back from the preset.
function dropOverlapping(block, path, flat = false) {
  const leaves = flat
    ? Object.keys(block).map((key) => [key])
    : leafEntries(block, { emptyObjectsAreLeaves: false }).map((entry) => entry.path);
  for (const leaf of leaves) if (overlaps(leaf, path)) unsetPath(block, leaf);
}

function preservePath(value, label, flat) {
  if (flat) {
    if (typeof value !== "string" || value.length === 0) fail(`${label} must be an action id`);
    return [value];
  }
  return splitPath(value, label);
}

function objectField(parsed, field, label) {
  const value = parsed[field] ?? {};
  if (!isPlainObject(value)) fail(`${label} field "${field}" must be an object`);
  return value;
}

/**
 * Overlay a local profile on the preset. The result is an ordinary manifest,
 * validated afterwards exactly like the preset alone, plus what only a profile
 * can express: the preset's disabled bundled extensions, files to delete and
 * files whose values came from local (usually secret) sources.
 */
export function composeManifest(preset, profile, profileDir, label = "profile") {
  const result = clone(preset);
  const selfDisable = [];
  const deleteFiles = new Set();
  const sensitiveFiles = new Set();

  const presetPackages = objectField(preset, "packages", "manifest");
  const packages = { ...presetPackages };
  for (const [source, value] of Object.entries(objectField(profile, "packages", label))) {
    if (/^-/.test(source) || !(NPM_SOURCE.test(source) || GIT_SOURCE.test(source))) {
      fail(`${label} package "${source}": use "npm:<name>" or "git:<host>/<path>"`);
    }
    const identity = identityOf(source);
    const presetKey = Object.keys(packages).find((key) => identityOf(key) === identity);
    const presetVersion = presetKey === undefined ? undefined : packages[presetKey];
    if (presetKey !== undefined) delete packages[presetKey];
    if (value === false) continue;
    if (isPlainObject(value)) {
      if (identity !== SELF_IDENTITY) {
        fail(`${label} package "${source}": only the preset itself (npm:@akichase/my-pi-preset) accepts an object; use a version string or false`);
      }
      for (const key of Object.keys(value)) {
        if (key !== "version" && key !== "disable") fail(`${label} package "${source}" has unknown field "${key}"; use "version" and/or "disable"`);
      }
      const disable = value.disable ?? [];
      if (!Array.isArray(disable)) fail(`${label} package "${source}" field "disable" must be an array of bundled extension names`);
      for (const [index, name] of disable.entries()) {
        if (typeof name !== "string" || !DIRECT_EXTENSION_NAME.test(name) || name.endsWith(".ts")) {
          fail(`${label} package "${source}" disable[${index}] must be a bundled extension name such as "memory"`);
        }
        if (!selfDisable.includes(name)) selfDisable.push(name);
      }
      if (value.version !== undefined && typeof value.version !== "string") {
        fail(`${label} package "${source}" field "version" must be a string`);
      }
      packages[source] = value.version ?? presetVersion ?? "latest";
      continue;
    }
    if (typeof value !== "string") fail(`${label} package "${source}" must be a version string, false, or (preset only) an object`);
    packages[source] = value;
  }
  result.packages = packages;

  const presetPreserve = objectField(preset, "preserve", "manifest");
  const profilePreserve = objectField(profile, "preserve", label);
  for (const key of Object.keys(profilePreserve)) {
    if (!["settings", "keybindings", "files", "extensions"].includes(key)) {
      fail(`"${label}.preserve.${key}" is not a domain; use "settings", "keybindings", "files" or "extensions"`);
    }
  }
  const preserve = clone(presetPreserve);

  // settings and keybindings: profile preserve takes keys back from the preset,
  // profile declarations take keys away from the preset's preserve list.
  for (const [domain, flat] of [["settings", false], ["keybindings", true]]) {
    const block = clone(objectField(preset, domain, "manifest"));
    const overlay = objectField(profile, domain, label);
    const own = profilePreserve[domain] ?? [];
    if (!Array.isArray(own)) fail(`"${label}.preserve.${domain}" must be an array`);
    for (const [index, value] of own.entries()) dropOverlapping(block, preservePath(value, `"${label}.preserve.${domain}[${index}]"`, flat), flat);
    result[domain] = flat ? { ...block, ...clone(overlay) } : mergeLeaves(block, overlay);
    const declared = flat ? Object.keys(overlay).map((key) => [key]) : leafEntries(overlay, { emptyObjectsAreLeaves: false }).map((entry) => entry.path);
    const inherited = (Array.isArray(presetPreserve[domain]) ? presetPreserve[domain] : []).filter((value, index) => {
      const path = preservePath(value, `"preserve.${domain}[${index}]"`, flat);
      return !declared.some((leaf) => overlaps(leaf, path));
    });
    preserve[domain] = [...inherited, ...own];
  }

  const files = clone(objectField(preset, "files", "manifest"));
  const preserveFiles = clone(isPlainObject(presetPreserve.files) ? presetPreserve.files : {});
  const ownPreserveFiles = profilePreserve.files ?? {};
  if (!isPlainObject(ownPreserveFiles)) fail(`"${label}.preserve.files" must be an object keyed by file name`);
  const profileFiles = objectField(profile, "files", label);
  // A profile `preserve.files` entry takes that key back from the preset's
  // declaration before the profile's own declarations are merged in, so an
  // overlap with the profile's own value is still reported by validation.
  for (const [name, list] of Object.entries(ownPreserveFiles)) {
    if (!Array.isArray(list)) fail(`"${label}.preserve.files.${name}" must be an array`);
    for (const [index, entry] of list.entries()) {
      const path = splitPath(entry, `"${label}.preserve.files.${name}[${index}]"`);
      if (isPlainObject(files[name])) dropOverlapping(files[name], path);
    }
  }
  for (const [name, value] of Object.entries(profileFiles)) {
    if (!FILE_NAME.test(name)) fail(`"${label}.files.${name}" must be a plain "<name>.json" file name in the agent directory`);
    if (value === false) {
      if (Object.hasOwn(ownPreserveFiles, name)) fail(`"${label}.files.${name}" is false but also listed in "${label}.preserve.files"`);
      delete files[name];
      delete preserveFiles[name];
      deleteFiles.add(name);
      continue;
    }
    let block = value;
    if (typeof value === "string") {
      block = loadJsonObject(resolve(profileDir, value), `${label} file for ${name}`);
      sensitiveFiles.add(name);
    } else if (!isPlainObject(value)) {
      fail(`"${label}.files.${name}" must be an object, a path to a JSON file, or false`);
    }
    files[name] = mergeLeaves(files[name], block);
    const declared = leafEntries(block, { emptyObjectsAreLeaves: false }).map((entry) => entry.path);
    if (Array.isArray(preserveFiles[name])) {
      preserveFiles[name] = preserveFiles[name].filter((entry, index) => {
        const path = splitPath(entry, `"preserve.files.${name}[${index}]"`);
        return !declared.some((leaf) => overlaps(leaf, path));
      });
    }
  }
  for (const [name, list] of Object.entries(ownPreserveFiles)) {
    preserveFiles[name] = [...(preserveFiles[name] ?? []), ...list];
  }
  result.files = files;
  preserve.files = preserveFiles;

  const ownExtensions = profilePreserve.extensions ?? [];
  if (!Array.isArray(ownExtensions)) fail(`"${label}.preserve.extensions" must be an array of direct extension entry names`);
  const inheritedExtensions = Array.isArray(presetPreserve.extensions) ? presetPreserve.extensions : [];
  preserve.extensions = [...inheritedExtensions, ...ownExtensions.filter((name) => !inheritedExtensions.includes(name))];
  result.preserve = preserve;

  return { manifest: result, selfDisable, deleteFiles: [...deleteFiles], sensitiveFiles: [...sensitiveFiles] };
}

function readManifest(path, profilePath) {
  step(`reading manifest ${path}`);
  let parsed = loadJsonObject(path, "manifest");
  checkTopLevel(parsed, `manifest ${path}`);
  let extras = { selfDisable: [], deleteFiles: [], sensitiveFiles: [] };
  if (profilePath) {
    info(`profile: ${profilePath}`);
    const profile = loadJsonObject(profilePath, "profile");
    checkTopLevel(profile, `profile ${profilePath}`);
    const composed = composeManifest(parsed, profile, dirname(profilePath));
    parsed = composed.manifest;
    extras = composed;
  }

  const packages = parsed.packages;
  if (!packages || !isPlainObject(packages)) {
    fail(`manifest ${path} must have an object "packages" field`);
  }

  const entries = Object.entries(packages).map(([source, version]) => {
    if (/^-/.test(source) || !(NPM_SOURCE.test(source) || GIT_SOURCE.test(source))) {
      fail(`unsupported source "${source}": use "npm:<name>" or "git:<host>/<path>"`);
    }
    if (typeof version !== "string" && version !== null && version !== undefined) {
      fail(`invalid version for "${source}": use a version string such as "latest"`);
    }
    const value = String(version ?? "").trim();
    if (/^-/.test(value) || /\s/.test(value)) {
      fail(`invalid version "${value}" for "${source}"`);
    }
    return UNPINNED.has(value) ? source : `${source}@${value}`;
  });

  const settings = parsed?.settings ?? {};
  if (!isPlainObject(settings)) fail(`manifest ${path} field "settings" must be an object`);
  // The settings block mirrors settings.json, so nesting is the only way to go
  // deeper. A dot in a top-level key would silently create a key pi ignores.
  // Deeper keys may contain dots, because real ones do (`modelThinkingLevels`
  // is keyed by `provider/model-4.1`).
  for (const key of Object.keys(settings)) {
    if (key.includes(".")) {
      fail(`"settings.${key}" looks like a path; nest objects instead: {"${key.split(".")[0]}": {"${key.split(".").slice(1).join(".")}": …}}`);
    }
  }
  const declaredSettings = leafEntries(settings, { emptyObjectsAreLeaves: false });
  for (const entry of declaredSettings) {
    if (PI_OWNED_SETTINGS.has(entry.path[0])) {
      fail(`"settings.${formatPath(entry.path)}" is maintained by pi itself and cannot be declared`);
    }
  }

  const keybindings = parsed?.keybindings ?? {};
  if (!isPlainObject(keybindings)) fail(`manifest ${path} field "keybindings" must be an object`);
  for (const [action, value] of Object.entries(keybindings)) {
    const ok =
      value === null ||
      (typeof value === "string" && value.length > 0) ||
      (Array.isArray(value) && value.every((key) => typeof key === "string" && key.length > 0));
    if (!ok) fail(`keybinding "${action}" must be a key, an array of keys, [] to disable, or null to drop it`);
  }
  const declaredKeybindings = Object.entries(keybindings).map(([action, value]) => ({ path: [action], value }));

  // One block per extension config file in the agent directory. Same leaf
  // semantics as `settings`, so a file this repo does not fully own can still
  // have one key declared.
  const rawFiles = parsed?.files ?? {};
  if (!isPlainObject(rawFiles)) fail(`manifest ${path} field "files" must be an object keyed by file name`);
  const declaredFiles = Object.entries(rawFiles).map(([name, block]) => {
    if (!FILE_NAME.test(name)) {
      fail(`"files.${name}" must be a plain "<name>.json" file name in the agent directory`);
    }
    const reason = UNMANAGEABLE_FILES.get(name);
    if (reason) fail(`"files.${name}" cannot be managed here: ${name} ${reason}`);
    if (!isPlainObject(block)) fail(`"files.${name}" must be an object mirroring that file`);
    for (const key of Object.keys(block)) {
      if (key.includes(".")) {
        fail(`"files.${name}.${key}" looks like a path; nest objects instead`);
      }
    }
    return { file: name, declared: leafEntries(block, { emptyObjectsAreLeaves: false }) };
  });

  const rawPreserve = parsed?.preserve ?? {};
  if (!isPlainObject(rawPreserve)) {
    fail(`manifest ${path} field "preserve" must be an object with "settings", "keybindings", "files" and/or "extensions" entries`);
  }
  for (const key of Object.keys(rawPreserve)) {
    if (key !== "settings" && key !== "keybindings" && key !== "files" && key !== "extensions") {
      fail(`"preserve.${key}" is not a domain; use "settings", "keybindings", "files" or "extensions"`);
    }
  }
  const preserve = { settings: [], keybindings: [], files: {}, extensions: [] };
  for (const domain of ["settings", "keybindings"]) {
    const list = rawPreserve[domain] ?? [];
    if (!Array.isArray(list)) fail(`"preserve.${domain}" must be an array`);
    preserve[domain] = list.map((value, index) => {
      // keybindings.json is flat and its action ids contain dots, so an entry
      // there is one literal key, never a dotted path.
      if (domain === "keybindings") {
        if (typeof value !== "string" || value.length === 0) fail(`"preserve.keybindings[${index}]" must be an action id`);
        return [value];
      }
      return splitPath(value, `"preserve.settings[${index}]"`);
    });
  }
  for (const entry of preserve.settings) {
    if (PI_OWNED_SETTINGS.has(entry[0])) continue; // already protected, harmless to list
    const clash = declaredSettings.find((declared) => overlaps(entry, declared.path));
    if (clash) fail(`"${formatPath(entry)}" is both declared in "settings" and listed in "preserve.settings"`);
  }
  for (const entry of preserve.keybindings) {
    if (declaredKeybindings.some((declared) => declared.path[0] === entry[0])) {
      fail(`"${entry[0]}" is both declared in "keybindings" and listed in "preserve.keybindings"`);
    }
  }

  // `preserve.files` is keyed by file name, because prune only ever reaches a
  // file the manifest declares. Preserving a key in a file nobody declares
  // would protect it from nothing, so it is a manifest error rather than a
  // silently useless entry.
  const rawPreserveFiles = rawPreserve.files ?? {};
  if (!isPlainObject(rawPreserveFiles)) {
    fail(`"preserve.files" must be an object keyed by file name, each value an array of key paths`);
  }
  for (const [name, list] of Object.entries(rawPreserveFiles)) {
    const target = declaredFiles.find((entry) => entry.file === name);
    if (!target) fail(`"preserve.files.${name}" names a file that "files" does not declare`);
    if (!Array.isArray(list)) fail(`"preserve.files.${name}" must be an array`);
    preserve.files[name] = list.map((value, index) => splitPath(value, `"preserve.files.${name}[${index}]"`));
    for (const entry of preserve.files[name]) {
      const clash = target.declared.find((declared) => overlaps(entry, declared.path));
      if (clash) fail(`"${formatPath(entry)}" in ${name} is both declared and preserved`);
    }
  }

  const rawPreserveExtensions = rawPreserve.extensions ?? [];
  if (!Array.isArray(rawPreserveExtensions)) fail(`"preserve.extensions" must be an array of direct extension entry names`);
  preserve.extensions = rawPreserveExtensions.map((value, index) => {
    if (typeof value !== "string" || !DIRECT_EXTENSION_NAME.test(value) || value === "node_modules") {
      fail(`"preserve.extensions[${index}]" must be a plain direct extension entry name`);
    }
    return value;
  });
  if (new Set(preserve.extensions).size !== preserve.extensions.length) {
    fail(`"preserve.extensions" cannot contain duplicate entry names`);
  }

  info(`${entries.length} packages declared: ${entries.join(", ")}`);
  info(`${declaredSettings.length} settings key(s) declared, ${declaredKeybindings.length} keybinding(s) declared`);
  if (declaredFiles.length > 0) {
    const summary = declaredFiles.map((entry) => `${entry.file} (${entry.declared.length})`).join(", ");
    info(`${declaredFiles.length} extension config file(s) declared: ${summary}`);
  }

  for (const name of extras.deleteFiles) {
    const reason = UNMANAGEABLE_FILES.get(name);
    if (reason) fail(`"files.${name}" cannot be managed here: ${name} ${reason}`);
  }
  if (extras.deleteFiles.length > 0) info(`${extras.deleteFiles.length} config file(s) to delete: ${extras.deleteFiles.join(", ")}`);

  return {
    desired: entries, declaredSettings, declaredKeybindings, declaredFiles, preserve,
    selfDisable: extras.selfDisable, deleteFiles: extras.deleteFiles, sensitiveFiles: new Set(extras.sensitiveFiles),
  };
}

// The local override is deliberately outside readManifest: arbitrary local
// sources in a published manifest must remain invalid. Derive the root from
// this script, not cwd or --manifest, so a downloaded script cannot register
// its temporary directory as a package.
function checkoutRoot() {
  const root = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), "..");
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (
      pkg.name !== "@akichase/my-pi-preset" ||
      !isPlainObject(pkg.pi) ||
      !Array.isArray(pkg.pi.extensions) ||
      !pkg.pi.extensions.includes("extensions/*.ts") ||
      !existsSync(join(root, ".git")) ||
      !statSync(join(root, "extensions")).isDirectory() ||
      !statSync(join(root, "scripts", "cli.mjs")).isFile() ||
      !statSync(join(root, "pi-preset.json")).isFile()
    ) return undefined;
    return root;
  } catch {
    return undefined;
  }
}

function selfPackageMode(manifest, dev) {
  const root = checkoutRoot();
  if (dev && !root) fail("--dev requires a local @akichase/my-pi-preset git checkout with package.json and its pi manifest");
  const selfEntries = manifest.desired.filter((source) => identityOf(source) === SELF_IDENTITY);
  if (dev && selfEntries.length !== 1) fail("--dev requires exactly one @akichase/my-pi-preset source in packages");
  if (!root || selfEntries.length !== 1) return undefined;
  if (dev) {
    manifest.desired = manifest.desired.map((source) => source === selfEntries[0] ? root : source);
    info(`dev source: ${root} (third-party sources unchanged)`);
  }
  return { root, dev };
}

// "npm:@scope/name@1.2.3" -> { name: "@scope/name", version: "1.2.3" }
function parseNpmSpec(spec) {
  const match = spec.match(/^(@?[^@]+(?:\/[^@]+)?)(?:@(.+))?$/);
  if (!match) return { name: spec, version: undefined };
  return { name: match[1] ?? spec, version: match[2] };
}

// Reduce a git source to "host/path", ignoring the ref and the URL style, so a
// manifest entry and an installed entry compare equal across ssh/https forms.
function parseGitSpec(spec) {
  let value = spec.replace(/^git:/, "");
  value = value.replace(/^(https?|ssh|git):\/\//i, "");
  value = value.replace(/^git@([^:/]+):/, "$1/");
  const at = value.lastIndexOf("@");
  const slash = value.indexOf("/");
  if (at > slash && slash >= 0) value = value.slice(0, at);
  value = value.replace(/^[^/@]+@/, "");
  return value.replace(/\.git$/, "").replace(/\/+$/, "").toLowerCase();
}

function identityOf(source) {
  const npm = source.match(NPM_SOURCE);
  // npm package names are lowercase; compare case-insensitively like git hosts.
  if (npm) return `npm:${parseNpmSpec(npm[1]).name.toLowerCase()}`;
  if (GIT_SOURCE.test(source)) return `git:${parseGitSpec(source)}`;
  return `local:${resolve(source)}`;
}

// A pinned npm version ("1.2.3") is never moved by `pi update`; a range or a
// missing version is.
function isPinnedNpm(source) {
  const npm = source.match(NPM_SOURCE);
  if (!npm) return false;
  const { version } = parseNpmSpec(npm[1]);
  return Boolean(version) && !UNPINNED.has(version);
}

function isPinned(source) {
  if (isPinnedNpm(source)) return true;
  // A git ref is part of the source string, so a ref change shows up as a
  // different source and is handled as an install.
  return false;
}

// ---------------------------------------------------------------------------
// packages
// ---------------------------------------------------------------------------

// Parse `pi list`, which prints two-space indented sources with an optional
// four-space indented install path underneath.
// `soft` is for reads after changes were applied: a failure there must not turn
// a completed sync into an error exit, so it returns undefined instead.
function readInstalled({ soft = false } = {}) {
  const result = spawnSync(PI, ["list"], { cwd: resolvePiCwd(), encoding: "utf8", timeout: COMMAND_TIMEOUT_MS });
  if (result.error) {
    const detail = result.error.code === "ETIMEDOUT" ? `timed out after ${COMMAND_TIMEOUT_MS / 1000}s` : result.error.message;
    if (soft) return undefined;
    fail(`cannot run pi: ${detail}`);
  }
  if (result.status !== 0) {
    if (soft) return undefined;
    fail(`pi list failed with exit code ${result.status}`);
  }

  const entries = [];
  let inUserScope = false;
  let current = null;

  for (const rawLine of result.stdout.replace(ANSI, "").split(/\r?\n/)) {
    if (rawLine.trim() === "User packages:") {
      inUserScope = true;
      continue;
    }
    if (rawLine.trim() === "Project packages:") {
      inUserScope = false;
      continue;
    }
    if (!inUserScope || rawLine.trim() === "") continue;

    if (/^\s{4}\S/.test(rawLine)) {
      if (current) current.installedPath = rawLine.trim();
      continue;
    }
    if (/^\s{2}\S/.test(rawLine)) {
      current = { source: rawLine.trim().replace(/ \(filtered\)$/, ""), installedPath: undefined };
      entries.push(current);
    }
  }

  info(`${entries.length} installed for the user`);
  return entries;
}

// `pi list` prints user-scope local sources relative to the agent directory,
// with the resolved install path underneath. Identify a local entry by that
// path, never by resolving the printed source against this process's cwd:
// a mismatch would make sync remove a declared local package as undeclared.
export function installedIdentity(entry) {
  if (NPM_SOURCE.test(entry.source) || GIT_SOURCE.test(entry.source)) return identityOf(entry.source);
  const path = entry.installedPath ?? resolve(resolveAgentDir(), entry.source);
  return `local:${realOrResolved(path)}`;
}

export function buildPackagePlan(desired, installed, selfMode) {
  const steps = [];
  const claimed = new Set();
  const switchedSources = new Set();

  // Git and local paths have distinct pi identities. Remove the opposite source
  // for this checkout before installing the desired one, not with the ordinary
  // removals afterwards; otherwise both copies register the same tools during /reload.
  for (const entry of installed) {
    const opposite = selfMode && (selfMode.dev ? SELF_IDENTITY : identityOf(selfMode.root));
    if (!opposite || installedIdentity(entry) !== opposite) continue;
    // pi remove deletes a managed git checkout. Running --dev inside that
    // checkout would delete the very local package we are about to register.
    if (selfMode.dev && entry.installedPath && resolve(entry.installedPath) === selfMode.root) {
      fail("--dev cannot use pi's managed git checkout; clone the repo into a separate working directory first");
    }
    switchedSources.add(entry.source);
    steps.push({
      domain: "packages", action: "remove", target: entry.source, beforeInstall: true,
      reason: "switch this repo between remote and dev sources",
    });
  }
  const byIdentity = new Map(installed.filter((entry) => !switchedSources.has(entry.source)).map((entry) => [installedIdentity(entry), entry]));

  for (const source of desired) {
    const identity = identityOf(source);
    const existing = byIdentity.get(identity);
    if (existing) claimed.add(identity);

    if (!existing) {
      steps.push({ domain: "packages", action: "install", target: source, reason: "not installed" });
    } else if (selfMode?.dev && source === selfMode.root) {
      // pi 1.1.0 loads local directories in place without installing dependencies
      // or updating them. pnpm install and edits belong to the checkout owner.
      steps.push({ domain: "packages", action: "keep", target: source, reason: "local checkout; loaded in place" });
    } else if (existing.source !== source) {
      steps.push({ domain: "packages", action: "install", target: source, reason: `different version: ${existing.source}` });
    } else if (!existing.installedPath) {
      steps.push({ domain: "packages", action: "install", target: source, reason: "declared but missing on disk" });
    } else if (isPinned(source)) {
      steps.push({ domain: "packages", action: "keep", target: source, reason: "pinned version" });
    } else {
      steps.push({ domain: "packages", action: "update", target: source, reason: "latest" });
    }
  }

  for (const entry of installed) {
    const identity = installedIdentity(entry);
    if (claimed.has(identity) || switchedSources.has(entry.source)) continue;
    steps.push({ domain: "packages", action: "remove", target: entry.source, reason: "not in manifest" });
  }

  return steps;
}

const PNPM_EXECUTABLES = new Set(["pnpm", "pnpm.cmd", "pnpm.exe"]);

function isOfflineEnv(env = process.env) {
  const value = env.PI_OFFLINE?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

function readSettingsQuietly(agentDir) {
  const file = join(agentDir, "settings.json");
  if (!existsSync(file)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    return isPlainObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

// Pi's `pi update` invokes `pnpm install <pkg>@latest --prefix <agentDir>/npm`
// when `npmCommand` is pnpm. Unlike `npm install`, `pnpm install` ignores
// positional package arguments and stops at "Already up to date" against the
// existing pnpm-lock.yaml. Running `pnpm add` directly updates both the
// lockfile and package.json while keeping Pi's managed-install peer flags.
export function resolvePnpmUpdateCommand(source, settings, agentDir, env = process.env) {
  if (isOfflineEnv(env)) return undefined;
  const npm = source.match(NPM_SOURCE);
  if (!npm) return undefined;
  const npmCommand = settings?.npmCommand;
  if (!Array.isArray(npmCommand) || npmCommand.length === 0) return undefined;
  if (!npmCommand.every((entry) => typeof entry === "string" && entry.length > 0)) return undefined;
  const [command, ...extraArgs] = npmCommand;
  if (!PNPM_EXECUTABLES.has(basename(command).toLowerCase())) return undefined;
  const npmDir = join(agentDir, "npm");
  if (!existsSync(join(npmDir, "package.json"))) return undefined;
  const installRoot = realOrResolved(npmDir);
  const spec = npm[1];
  const { name, version } = parseNpmSpec(spec);
  const targetSpec = version ? spec : `${name}@latest`;
  const args = [
    ...extraArgs,
    "add",
    targetSpec,
    "--dir",
    installRoot,
    "--config.auto-install-peers=false",
    "--config.strict-peer-dependencies=false",
    "--config.strict-dep-builds=false",
  ];
  // pnpm v11 enforces a 24h minimumReleaseAge across the entire lockfile on
  // every `pnpm add`. Exempt this preset on all updates so subsequent package
  // updates succeed within 24h of a preset release while keeping the cooldown
  // for third-party and transitive packages.
  args.push(`--config.minimum-release-age-exclude=${SELF_PACKAGE_NAME}`);
  return {
    command,
    args,
    cwd: installRoot,
  };
}

export function buildPnpmExcludeEnv(env = process.env) {
  const key = "npm_config_minimum_release_age_exclude";
  const existing = env[key]?.trim();
  if (!existing) {
    return { ...env, [key]: SELF_PACKAGE_NAME };
  }
  const entries = existing.split(/[\s,]+/).filter(Boolean);
  if (entries.includes(SELF_PACKAGE_NAME)) {
    return env;
  }
  return { ...env, [key]: `${existing},${SELF_PACKAGE_NAME}` };
}

function runCommand(command, args, cwd, label, env = process.env) {
  info(`running: ${command} ${args.join(" ")}`);
  const started = Date.now();
  const result = spawnSync(command, args, { cwd, env, stdio: "inherit", timeout: COMMAND_TIMEOUT_MS });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.error) {
    if (result.error.code === "ETIMEDOUT") return `timed out after ${COMMAND_TIMEOUT_MS / 1000}s`;
    return `cannot run ${label}: ${result.error.message} (after ${seconds}s)`;
  }
  if (result.status !== 0) return `${label} ${args.join(" ")} exited with ${result.status} (after ${seconds}s)`;
  return undefined;
}

function runPi(action, source) {
  if (action === "update") {
    const agentDir = resolveAgentDir();
    const pnpmUpdate = resolvePnpmUpdateCommand(source, readSettingsQuietly(agentDir), agentDir);
    if (pnpmUpdate) {
      return runCommand(pnpmUpdate.command, pnpmUpdate.args, pnpmUpdate.cwd, basename(pnpmUpdate.command));
    }
  }
  const args = action === "install" ? ["install", source] : action === "remove" ? ["remove", source] : ["update", source];
  return runCommand(PI, args, resolvePiCwd(), "pi", buildPnpmExcludeEnv());
}

// ---------------------------------------------------------------------------
// direct user extensions
// ---------------------------------------------------------------------------

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Mirrors Pi's package-manifest check closely enough to identify one direct directory entry. */
function hasPiExtensionEntry(directory) {
  const packageJson = join(directory, "package.json");
  if (!existsSync(packageJson)) return false;
  try {
    const parsed = JSON.parse(readFileSync(packageJson, "utf8").replace(/^\uFEFF/, ""));
    const entries = parsed?.pi?.extensions;
    return Array.isArray(entries) && entries.every((entry) => typeof entry === "string") &&
      entries.some((entry) => existsSync(resolve(directory, entry)));
  } catch {
    return false;
  }
}

/** Pi treats a directory package manifest first, then its conventional index files. */
function isDirectExtensionDirectory(directory) {
  return hasPiExtensionEntry(directory) || isFile(join(directory, "index.ts")) || isFile(join(directory, "index.js"));
}

/**
 * Discover only direct Pi extension roots. A package/index at the shared root changes Pi's
 * discovery semantics for every child, so prune refuses that ambiguous layout rather than
 * deleting unrelated support files beside it.
 */
function readDirectExtensions(directory) {
  if (!existsSync(directory)) return [];
  if (!isDirectory(directory)) fail(`extensions root ${directory} is not a directory`);
  if (isDirectExtensionDirectory(directory)) {
    fail(`cannot prune extensions: ${directory} is itself a Pi extension; move that package out of the shared extensions root first`);
  }

  let names;
  try {
    names = readdirSync(directory).sort();
  } catch {
    // An unavailable user extensions root has no safely discoverable entries;
    // it is not an error for an otherwise selected sync domain.
    return [];
  }

  const entries = [];
  for (const name of names) {
    // Pi's automatic extension discovery ignores hidden entries and node_modules.
    if (name.startsWith(".") || name === "node_modules") continue;
    const path = join(directory, name);
    if (isFile(path) && DIRECT_EXTENSION_FILE.test(name)) {
      entries.push({ path, target: name, directory: false });
    } else if (isDirectory(path) && isDirectExtensionDirectory(path)) {
      entries.push({ path, target: name, directory: true });
    }
  }
  return entries;
}

export function buildExtensionPlan(entries, preserve) {
  const protectedEntries = new Set(preserve);
  return entries.map((entry) => {
    if (protectedEntries.has(entry.target)) {
      return { domain: "extensions", action: "preserve", target: entry.target, path: entry.path, directory: entry.directory, reason: "listed in preserve.extensions" };
    }
    return { domain: "extensions", action: "remove", target: entry.target, path: entry.path, directory: entry.directory, reason: "not in preserve.extensions" };
  });
}

function removeExtension(entry) {
  rmSync(entry.path, { recursive: entry.directory, force: true });
}

// ---------------------------------------------------------------------------
// settings.json / keybindings.json
// ---------------------------------------------------------------------------

function readJsonFile(file, label) {
  step(`reading ${file}${existsSync(file) ? "" : " (absent)"}`);
  if (!existsSync(file)) return {};
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    fail(`cannot read ${file}: ${error.message}`);
  }
  // A BOM is accepted by pi's own loader, so accept it here too.
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  if (raw.trim() === "") return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    // Refuse rather than overwrite: a broken file is more likely a half-finished
    // hand edit than something to throw away.
    fail(`${file} is not valid JSON (${jsonErrorDetail(error)}); fix it before syncing ${label}`);
  }
  if (!isPlainObject(parsed)) fail(`${file} must contain a JSON object`);
  return parsed;
}

function render(value) {
  return value === undefined ? "(unset)" : JSON.stringify(value);
}

// Plan output goes to terminals and build logs. Values under a key that looks
// like a credential are never printed, whatever file they live in.
const SENSITIVE_KEY = /api[-_]?key|key$|secret|password|passwd|credential|bearer|authorization|token$/i;

export function isSensitivePath(path) {
  return path.some((segment) => SENSITIVE_KEY.test(segment));
}

// keybindings.json accepts a single key or a list, so "ctrl+r" and ["ctrl+r"]
// mean the same thing. Compare normalized, write what the manifest says.
export function normalizeKeybinding(value) {
  if (value === null || value === undefined) return value;
  return Array.isArray(value) ? value : [value];
}

export function buildConfigPlan({ domain, declared, current, preserve, protectedTopKeys = new Set(), equals = deepEqual, flat = false, targetPrefix = "", redact = () => false }) {
  const steps = [];
  // A value can be a whole subtree (a declared null or a scalar replacing a
  // section), so credential keys nested inside it are masked too.
  const mask = (path, value) => {
    if (redact(path)) return "***";
    if (Array.isArray(value)) return value.map((child) => mask(path, child));
    if (!isPlainObject(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, mask([...path, key], child)]));
  };
  const show = (path, value) => (value === undefined ? render(value) : redact(path) ? "***" : render(mask(path, value)));
  const declaredPaths = declared.map((entry) => entry.path);

  for (const entry of declared) {
    const existing = getPath(current, entry.path);
    const target = `${targetPrefix}${formatPath(entry.path)}`;
    if (entry.value === null) {
      // A tombstone: declared so it gets removed, and stays declared so every
      // machine removes it. No state file needed to remember what we managed.
      if (existing.found) {
        steps.push({ domain, action: "unset", target, path: entry.path, reason: `was ${show(entry.path, existing.value)} (declared null)` });
      }
      continue;
    }
    if (existing.found && equals(existing.value, entry.value)) {
      steps.push({ domain, action: "keep", target, path: entry.path, reason: `= ${show(entry.path, existing.value)}` });
      continue;
    }
    steps.push({
      domain,
      action: "set",
      target,
      path: entry.path,
      value: entry.value,
      reason: `${show(entry.path, existing.found ? existing.value : undefined)} -> ${show(entry.path, entry.value)}`,
    });
  }

  // keybindings.json is flat, so its entries are whole top-level keys. Walking
  // it to the leaves would invent dotted paths out of a malformed value.
  const currentEntries = flat
    ? Object.entries(current).map(([key, value]) => ({ path: [key], value }))
    : leafEntries(current, { emptyObjectsAreLeaves: true });
  for (const entry of currentEntries) {
    if (protectedTopKeys.has(entry.path[0])) continue;
    // Already handled above: the declared path either is this path, replaces the
    // subtree it sits in, or is created inside it.
    if (declaredPaths.some((path) => overlaps(path, entry.path))) continue;
    const target = `${targetPrefix}${formatPath(entry.path)}`;
    if (preserve.some((path) => overlaps(path, entry.path))) {
      steps.push({ domain, action: "preserve", target, path: entry.path, reason: `= ${show(entry.path, entry.value)}` });
      continue;
    }
    steps.push({ domain, action: "unset", target, path: entry.path, reason: `was ${show(entry.path, entry.value)} (not declared)` });
  }

  return steps;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// pi serializes its own settings writes with proper-lockfile, whose primitive is
// `mkdir <file>.lock` (FileSettingsStorage in pi 1.1.0). Taking the same lock
// the same way makes this write mutually exclusive with a running pi's write
// without adding a dependency -- sync.mjs has to run straight from `curl | sh`.
const LOCK_STALE_MS = 10_000; // proper-lockfile's default staleness window
const LOCK_WAIT_MS = 5_000;

function withLock(file, fn) {
  const lock = `${file}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let age = Number.POSITIVE_INFINITY;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        continue; // released while we looked; try again right away
      }
      if (age > LOCK_STALE_MS) {
        try {
          rmdirSync(lock);
        } catch {
          // someone else cleaned it up first
        }
        continue;
      }
      if (Date.now() > deadline) throw new Error(`${file} is locked by another process (${lock})`);
      sleepSync(50);
    }
  }
  try {
    return fn();
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      // nothing useful to do if the lock is already gone
    }
  }
}

function applyConfigPlan(file, steps) {
  const actionable = steps.filter((entry) => entry.action === "set" || entry.action === "unset");
  if (actionable.length === 0) return { changed: false };

  return withLock(file, () => {
    // Re-read under the lock instead of reusing the planning snapshot: package
    // steps ran first and `pi install` rewrites settings.json. Applying path
    // operations to fresh content keeps pi's own keys intact.
    let current = {};
    if (existsSync(file)) {
      const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
      if (raw.trim() !== "") {
        try {
          current = JSON.parse(raw);
        } catch (error) {
          throw new Error(`${file} became invalid JSON (${jsonErrorDetail(error)})`);
        }
      }
    }
    if (!isPlainObject(current)) throw new Error(`${file} must contain a JSON object`);

    const before = JSON.stringify(current, null, 2);
    for (const entry of actionable) {
      if (entry.action === "set") setPath(current, entry.path, entry.value);
      else unsetPath(current, entry.path);
    }
    // Same shape pi writes: two-space indent, no trailing newline.
    const after = JSON.stringify(current, null, 2);
    if (after === before) return { changed: false };

    const tmp = `${file}.my-pi-preset.tmp`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, after, "utf8");
    try {
      renameSync(tmp, file);
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
    info(`wrote ${file} (${actionable.length} change(s))`);
    return { changed: true };
  });
}

// ---------------------------------------------------------------------------
// bundled extensions of this preset
//
// The preset is one Pi package; its bundled extensions are turned off through
// Pi's own package filter on the preset's entry in settings.json:
//   { "source": "<preset>", "extensions": ["!extensions/memory.ts"] }
// Only that entry's shape is written here; every other package entry (and the
// preset's source string itself) stays owned by `pi install` / `pi remove`.
// ---------------------------------------------------------------------------

function realOrResolved(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

// Pi stores user-scope local package paths relative to the agent directory.
function isSelfSettingsSource(source, selfSource, agentDir) {
  if (typeof source !== "string") return false;
  if (NPM_SOURCE.test(selfSource) || GIT_SOURCE.test(selfSource)) {
    return (NPM_SOURCE.test(source) || GIT_SOURCE.test(source)) && identityOf(source) === identityOf(selfSource);
  }
  if (NPM_SOURCE.test(source) || GIT_SOURCE.test(source)) return false;
  return realOrResolved(resolve(agentDir, source)) === realOrResolved(selfSource);
}

function sourceOf(entry) {
  return typeof entry === "string" ? entry : isPlainObject(entry) ? entry.source : undefined;
}

export function desiredSelfEntry(source, disable) {
  return disable.length === 0 ? source : { source, extensions: disable.map((name) => `!extensions/${name}.ts`) };
}

export function bundledExtensionNames(packageRoot) {
  try {
    return readdirSync(join(packageRoot, "extensions"))
      .filter((name) => /\.ts$/.test(name) && !name.startsWith("."))
      .map((name) => name.replace(/\.ts$/, ""))
      .sort();
  } catch {
    return undefined;
  }
}

function warnUnknownBundled(disable, packageRoot) {
  const names = bundledExtensionNames(packageRoot);
  if (!names) return;
  for (const name of disable) {
    if (!names.includes(name)) console.error(`  warning: bundled extension "${name}" is not in this preset; ignored`);
  }
}

export function buildSelfFilterPlan(settingsPackages, selfSource, disable, agentDir) {
  const list = Array.isArray(settingsPackages) ? settingsPackages : [];
  const current = list.find((entry) => isSelfSettingsSource(sourceOf(entry), selfSource, agentDir));
  const target = `${selfSource} (bundled extensions)`;
  const describe = (entry) => {
    const filters = isPlainObject(entry) ? entry.extensions : undefined;
    return Array.isArray(filters) ? JSON.stringify(filters) : "all";
  };
  const wanted = disable.length === 0 ? "all" : JSON.stringify(desiredSelfEntry("", disable).extensions);
  if (current === undefined) {
    if (disable.length === 0) return [];
    return [{ domain: "packages", action: "filter", target, disable, reason: `all -> ${wanted} (after install)` }];
  }
  if (deepEqual(current, desiredSelfEntry(sourceOf(current), disable))) {
    return [{ domain: "packages", action: "keep", target, reason: `= ${wanted}` }];
  }
  return [{ domain: "packages", action: "filter", target, disable, reason: `${describe(current)} -> ${wanted}` }];
}

function applySelfFilter(file, selfSource, disable, agentDir) {
  return withLock(file, () => {
    const raw = existsSync(file) ? readFileSync(file, "utf8").replace(/^\uFEFF/, "") : "";
    let current = {};
    if (raw.trim() !== "") {
      try {
        current = JSON.parse(raw);
      } catch (error) {
        throw new Error(`${file} became invalid JSON (${jsonErrorDetail(error)})`);
      }
    }
    if (!isPlainObject(current)) throw new Error(`${file} must contain a JSON object`);
    const list = Array.isArray(current.packages) ? current.packages : [];
    const index = list.findIndex((entry) => isSelfSettingsSource(sourceOf(entry), selfSource, agentDir));
    if (index === -1) throw new Error(`the preset package is not registered in ${file}`);
    const next = desiredSelfEntry(sourceOf(list[index]), disable);
    if (deepEqual(list[index], next)) return { changed: false };
    const before = JSON.stringify(current, null, 2);
    current.packages = list.map((entry, position) => (position === index ? next : entry));
    const after = JSON.stringify(current, null, 2);
    if (after === before) return { changed: false };
    const tmp = `${file}.my-pi-preset.tmp`;
    writeFileSync(tmp, after, "utf8");
    try {
      renameSync(tmp, file);
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
    return { changed: true };
  });
}

// ---------------------------------------------------------------------------
// Final summary
//
// One fact per line, sorted, so two runs (two image builds, say) can be
// compared with a plain diff.
// ---------------------------------------------------------------------------

function packageVersion(path) {
  try {
    return JSON.parse(readFileSync(join(path, "package.json"), "utf8")).version;
  } catch {
    return undefined;
  }
}

function gitCommit(path) {
  const result = spawnSync("git", ["-C", path, "rev-parse", "--short", "HEAD"], { encoding: "utf8", timeout: 10_000 });
  return result.status === 0 ? result.stdout.trim() || undefined : undefined;
}

export function summaryLines({ packages, selfSource, selfRoot, selfDisable, files, deletedFiles }) {
  const lines = [];
  if (packages) {
    const rows = [];
    for (const entry of packages) {
      const isSelf = selfSource !== undefined && installedIdentity(entry) === identityOf(selfSource);
      const path = entry.installedPath;
      const version = !path
        ? "missing"
        : NPM_SOURCE.test(entry.source)
          ? packageVersion(path) ?? "unknown"
          : gitCommit(path) ?? packageVersion(path) ?? "unknown";
      rows.push(`${isSelf ? "preset " : "package"}  ${entry.source}  ${version}`);
    }
    lines.push(...rows.sort());
    if (selfSource && selfRoot) {
      const names = bundledExtensionNames(selfRoot) ?? [];
      for (const name of names) lines.push(`builtin  ${selfDisable.includes(name) ? "disabled" : "enabled "}  ${name}`);
    }
  }
  for (const name of [...files].sort()) lines.push(`file     written  ${name}`);
  for (const name of [...deletedFiles].sort()) lines.push(`file     deleted  ${name}`);
  return lines;
}

function printSummary(context) {
  const lines = summaryLines(context);
  if (lines.length === 0) return;
  console.error("");
  console.error("Summary");
  for (const line of lines) console.error(`  ${line}`);
}

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

function parseDomains(value, label) {
  const parts = String(value)
    .split(/[,\s]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) fail(`${label} needs at least one domain: ${DOMAINS.join(", ")}, all, or none`);
  const selected = new Set();
  for (const part of parts) {
    if (part === "all") {
      for (const domain of DOMAINS) selected.add(domain);
    } else if (part === "none") {
      selected.clear();
    } else if (DOMAINS.includes(part)) {
      selected.add(part);
    } else {
      fail(`${label}: unknown domain "${part}"; use ${DOMAINS.join(", ")}, all, or none`);
    }
  }
  return selected;
}

export function main(argv = process.argv.slice(2)) {
const { values } = parseArgs({
  args: argv,
  options: {
    manifest: { type: "string" },
    dev: { type: "boolean", default: false },
    sync: { type: "string" },
    profile: { type: "string" },
    "dry-run": { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

if (values.help) {
  console.log(`Usage: node scripts/sync.mjs [options]

  --manifest <path>   Manifest to apply (default: pi-preset.json next to this script's parent)
  --profile <path>    Local profile overlaid on the manifest (same format as pi-preset.json)
  --sync <domains>    Domains to reconcile: packages, settings, keybindings, files, extensions, all, none
                      (default: all)
  --dev               Load this repo from the executing script's git checkout; third-party
                      packages remain remote. Requires a local checkout.
  --dry-run           Print the plan without changing anything

A synced domain is owned completely by the manifest: whatever it does not
declare is removed, except the "preserve" lists and the settings keys pi
maintains itself (packages, lastChangelogVersion, extensionChangelogVersions).
An unsynced domain is never read or written. "files" reaches only the files
"files" declares; a file the manifest never mentions is never read, written or
removed. "extensions" reaches only direct Pi extension entries under the user
extensions root; it never recursively treats JSON or other ordinary files as
extensions.`);
  process.exit(0);
}

const syncDomains = parseDomains(values.sync ?? "all", "--sync");

const scriptDir = dirname(fileURLToPath(import.meta.url));
const manifestPath = values.manifest ? resolve(values.manifest) : join(scriptDir, "..", "pi-preset.json");
const agentDir = resolveAgentDir();
const settingsFile = join(agentDir, "settings.json");
const keybindingsFile = join(agentDir, "keybindings.json");

const manifest = readManifest(manifestPath, values.profile ? resolve(values.profile) : undefined);
const selfMode = selfPackageMode(manifest, values.dev);

const hasConfigurationDomain = ["settings", "keybindings", "files", "extensions"].some((domain) => syncDomains.has(domain));
if (syncDomains.has("packages")) {
  step(hasConfigurationDomain ? "reading Pi packages and configuration" : "reading Pi packages");
} else if (hasConfigurationDomain) {
  step("reading Pi configuration");
}

const installed = syncDomains.has("packages") ? readInstalled() : [];
const currentSettings = syncDomains.has("settings") ? readJsonFile(settingsFile, "settings") : {};
const currentKeybindings = syncDomains.has("keybindings") ? readJsonFile(keybindingsFile, "keybindings") : {};
const fileTargets = syncDomains.has("files")
  ? manifest.declaredFiles.map((entry) => {
      const path = join(agentDir, entry.file);
      return { ...entry, path, current: readJsonFile(path, `files ${entry.file}`) };
    })
  : [];
const extensionEntries = syncDomains.has("extensions")
  ? readDirectExtensions(join(agentDir, "extensions"))
  : [];

step("comparing manifest with this machine");

const plan = [];

// The preset entry this run declares: its git source, or the checkout with --dev.
const selfSource = manifest.desired.find((source) => identityOf(source) === SELF_IDENTITY || (selfMode?.dev && source === selfMode.root));
let selfRoot = selfMode?.dev ? selfMode.root : undefined;

if (syncDomains.has("packages")) {
  plan.push(...buildPackagePlan(manifest.desired, installed, selfMode));
  if (selfSource) {
    selfRoot ??= installed.find((entry) => installedIdentity(entry) === identityOf(selfSource))?.installedPath;
    if (selfRoot) warnUnknownBundled(manifest.selfDisable, selfRoot);
    else if (manifest.selfDisable.length > 0) info("bundled extension names are checked after the preset is installed");
    const settingsSnapshot = syncDomains.has("settings") ? currentSettings : readJsonFile(settingsFile, "the preset package filter");
    plan.push(...buildSelfFilterPlan(settingsSnapshot.packages, selfSource, manifest.selfDisable, agentDir));
  } else if (manifest.selfDisable.length > 0) {
    console.error("  warning: \"disable\" applies to the preset package, which this manifest does not install; ignored");
  }
}

if (syncDomains.has("settings")) {
  plan.push(
    ...buildConfigPlan({
      domain: "settings",
      declared: manifest.declaredSettings,
      current: currentSettings,
      preserve: manifest.preserve.settings,
      protectedTopKeys: PI_OWNED_SETTINGS,
      redact: isSensitivePath,
    }),
  );
}

if (syncDomains.has("keybindings")) {
  plan.push(
    ...buildConfigPlan({
      domain: "keybindings",
      declared: manifest.declaredKeybindings,
      current: currentKeybindings,
      preserve: manifest.preserve.keybindings,
      equals: (a, b) => deepEqual(normalizeKeybinding(a), normalizeKeybinding(b)),
      flat: true,
      redact: isSensitivePath,
    }),
  );
}

for (const target of fileTargets) {
  plan.push(
    ...buildConfigPlan({
      domain: "files",
      declared: target.declared,
      current: target.current,
      preserve: manifest.preserve.files[target.file] ?? [],
      // The plan table lists every domain together, so a bare "searchShortcut"
      // would not say which file it lives in.
      targetPrefix: `${target.file}:`,
      // models.json carries provider keys and headers, and a profile file
      // referenced by path is usually a local secret source: hide every value.
      redact: target.file === "models.json" || manifest.sensitiveFiles.has(target.file) ? () => true : isSensitivePath,
    }).map((entry) => ({ ...entry, file: target.path })),
  );
}

if (syncDomains.has("files")) {
  for (const name of manifest.deleteFiles) {
    const path = join(agentDir, name);
    if (existsSync(path)) plan.push({ domain: "files", action: "delete", target: name, path, reason: "disabled by profile" });
  }
}

if (syncDomains.has("extensions")) {
  plan.push(...buildExtensionPlan(extensionEntries, manifest.preserve.extensions));
}

const modeLine = DOMAINS.filter((domain) => syncDomains.has(domain)).join(", ");
const skipped = DOMAINS.filter((domain) => !syncDomains.has(domain));
console.error(`      sync     ${modeLine || "nothing selected"} (undeclared entries are removed)`);
if (skipped.length > 0) console.error(`      skip     ${skipped.join(", ")} (not selected)`);
console.error("");

const actionWidth = Math.max(...plan.map((entry) => entry.action.length), 8);
const domainWidth = Math.max(...plan.map((entry) => entry.domain.length), 8);
const targetWidth = Math.min(Math.max(...plan.map((entry) => entry.target.length), 8), 44);
for (const entry of plan) {
  const action = entry.action.padEnd(actionWidth);
  const domain = entry.domain.padEnd(domainWidth);
  const target = entry.target.padEnd(targetWidth);
  console.error(`      ${action}  ${domain}  ${target}  ${entry.reason ?? ""}`.trimEnd());
}

const counts = plan.reduce((acc, entry) => ({ ...acc, [entry.action]: (acc[entry.action] ?? 0) + 1 }), {});
console.error("");
console.error(
  `      ${
    Object.entries(counts)
      .map(([action, count]) => `${count} ${action}`)
      .join(", ") || "nothing to do"
  }`,
);

if (values["dry-run"]) {
  console.error("");
  console.error("Dry run: nothing was changed.");
  process.exit(0);
}

const packageSteps = plan.filter((entry) => entry.domain === "packages" && entry.action !== "keep" && entry.action !== "filter");
const filterSteps = plan.filter((entry) => entry.domain === "packages" && entry.action === "filter");
const extensionSteps = plan.filter((entry) => entry.domain === "extensions" && entry.action === "remove");
const fileDeleteSteps = plan.filter((entry) => entry.domain === "files" && entry.action === "delete");
const isWrite = (entry) => entry.action === "set" || entry.action === "unset";
// One write step per file, in the order they are applied.
const writeTargets = [
  ["settings", settingsFile, plan.filter((entry) => entry.domain === "settings" && isWrite(entry))],
  ["keybindings", keybindingsFile, plan.filter((entry) => entry.domain === "keybindings" && isWrite(entry))],
  ...fileTargets.map((target) => [
    target.file,
    target.path,
    plan.filter((entry) => entry.domain === "files" && entry.file === target.path && isWrite(entry)),
  ]),
].filter(([, , steps]) => steps.length > 0);
const totalSteps = packageSteps.length + filterSteps.length + writeTargets.length + fileDeleteSteps.length + extensionSteps.length;

const finish = () => {
  const packagesAfter = syncDomains.has("packages")
    ? (totalSteps === 0 ? installed : readInstalled({ soft: true }))
    : undefined;
  if (selfSource && !selfRoot && packagesAfter) {
    selfRoot = packagesAfter.find((entry) => installedIdentity(entry) === identityOf(selfSource))?.installedPath;
  }
  printSummary({
    packages: packagesAfter,
    selfSource,
    selfRoot,
    selfDisable: manifest.selfDisable,
    files: syncDomains.has("files") ? manifest.declaredFiles.map((entry) => entry.file) : [],
    deletedFiles: fileDeleteSteps.map((entry) => entry.target),
  });
};

if (totalSteps === 0) {
  console.error("");
  console.error("Already up to date. Nothing to do.");
  finish();
  process.exit(0);
}

console.error("");

const failures = [];
stepNumber = 0;

// Source-switch removals are a prerequisite, not ordinary removals. A
// failed removal must abort before any install (or config write), rather than
// leaving both copies registered. Unrelated steps keep their original order.
for (const entry of packageSteps.filter((candidate) => candidate.beforeInstall)) {
  step(`remove ${entry.target}`, totalSteps);
  const message = runPi("remove", entry.target);
  if (message) fail(`source switch aborted: ${message}; no packages were installed`);
  info("ok");
}

// Packages go first: `pi install` writes settings.json, and the config writes
// below re-read the file afterwards.
for (const action of ["install", "update", "remove"]) {
  for (const entry of packageSteps.filter((candidate) => candidate.action === action && !candidate.beforeInstall)) {
    step(`${action} ${entry.target}`, totalSteps);
    const message = runPi(action, entry.target);
    if (message) {
      console.error(`  failed: ${message}`);
      failures.push(`${entry.target}: ${message}`);
    } else {
      info("ok");
    }
  }
}

for (const entry of filterSteps) {
  step(`filter ${entry.target}`, totalSteps);
  try {
    if (!selfRoot) {
      selfRoot = readInstalled({ soft: true })?.find((candidate) => installedIdentity(candidate) === identityOf(selfSource))?.installedPath;
      if (selfRoot) warnUnknownBundled(entry.disable, selfRoot);
    }
    const { changed } = applySelfFilter(settingsFile, selfSource, entry.disable, agentDir);
    info(changed ? "ok" : "already matched on disk; nothing written");
  } catch (error) {
    console.error(`  failed: ${error.message}`);
    failures.push(`${entry.target}: ${error.message}`);
  }
}

for (const [label, file, steps] of writeTargets) {
  step(`writing ${label} (${steps.length} key(s))`, totalSteps);
  try {
    const { changed } = applyConfigPlan(file, steps);
    info(changed ? "ok" : "already matched on disk; nothing written");
  } catch (error) {
    console.error(`  failed: ${error.message}`);
    failures.push(`${label}: ${error.message}`);
  }
}

for (const entry of fileDeleteSteps) {
  step(`delete ${entry.target}`, totalSteps);
  try {
    rmSync(entry.path, { force: true });
    info("ok");
  } catch (error) {
    console.error(`  failed: ${error.message}`);
    failures.push(`${entry.target}: ${error.message}`);
  }
}

for (const entry of extensionSteps) {
  step(`remove extension ${entry.target}`, totalSteps);
  try {
    removeExtension(entry);
    info("ok");
  } catch (error) {
    console.error(`  failed: ${error.message}`);
    failures.push(`${entry.target}: ${error.message}`);
  }
}

console.error("");
if (failures.length > 0) {
  console.error(`${failures.length} of ${totalSteps} steps failed.`);
  process.exit(1);
}
console.error(`Done. ${totalSteps} step(s) applied. Run /reload in pi, or restart it, to pick up changes.`);
finish();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
