import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

// Guards package.json's `pi.extensions` declaration.
//
// Without it, pi auto-discovers extensions under `extensions/`: every top-level `.ts` file
// AND every subdirectory with an `index.ts` (see collectAutoExtensionEntries /
// resolveExtensionEntries in pi 1.1.0's core/package-manager.js). That makes the vendored
// `extensions/process-tasks/index.ts` load a second time as an extension of its own, next to
// `extensions/task-composition.ts` which deliberately loads it as a library — so `bash`,
// `bash_bg`, `jobs`, `monitor` and two shortcuts get registered twice and pi reports
// conflicts. The declaration is the only thing keeping vendored directories out.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const manifest = packageJson.pi;
const preset = JSON.parse(readFileSync(join(root, "pi-preset.json"), "utf8"));

/** Mirrors pi's expandPackageGlob + collectFilesFromManifestEntries for plain file entries. */
function declaredExtensions() {
  return manifest.extensions
    .flatMap((entry) => (entry.includes("*") ? globSync(entry, { cwd: root }) : [entry]))
    .map((match) => relative(root, resolve(root, match)))
    .sort();
}

describe("package.json pi.extensions", () => {
  it("is declared", () => {
    assert.ok(Array.isArray(manifest?.extensions) && manifest.extensions.length > 0, "package.json needs a pi.extensions array, or pi falls back to auto-discovery");
  });

  it("loads every top-level extension file", () => {
    assert.deepEqual(declaredExtensions(), globSync("extensions/*.ts", { cwd: root }).sort());
  });

  it("loads nothing from a subdirectory of extensions/", () => {
    // Vendored code (extensions/process-tasks) and tests (extensions/__tests__) live there and
    // are loaded by our own extensions, or not at all.
    const nested = declaredExtensions().filter((path) => path.split(/[/\\]/).length > 2);
    assert.deepEqual(nested, [], `these would load as standalone extensions: ${nested.join(", ")}`);
  });

  it("loads independent path continuation once, never its helpers", () => {
    assert.equal(declaredExtensions().filter(path => path === "extensions/at-path-completion.ts").length, 1);
    assert.equal(declaredExtensions().some(path => path.startsWith("extensions/at-path-completion/")), false);
    assert.ok(existsSync(join(root, "extensions/at-path-completion/index.ts")));
  });

  it("keeps composition-owned packages out of the preset and its runtime copies", () => {
    for (const source of ["npm:pi-patty-bg-tasks", "npm:@heyhuynhgiabuu/pi-pretty", "npm:@tintinweb/pi-subagents"]) {
      assert.equal(Object.hasOwn(preset.packages, source), false);
    }
    assert.equal(Object.hasOwn(packageJson.dependencies, "@tintinweb/pi-subagents"), false);
    assert.equal(Object.hasOwn(packageJson.dependencies, "@heyhuynhgiabuu/pi-pretty"), false);
    assert.equal(Object.hasOwn(preset.files, "pi-pretty.json"), false);
    assert.ok(packageJson.dependencies.shiki);
    assert.ok(packageJson.dependencies["@shikijs/cli"]);
    assert.equal(declaredExtensions().filter(path => path === "extensions/beautify.ts").length, 1);
    assert.equal(Object.hasOwn(packageJson.dependencies, "croner"), false, "subagent scheduling was removed");
    assert.ok(packageJson.dependencies.nanoid);
    assert.ok(packageJson.peerDependencies["@earendil-works/pi-coding-agent"]);
    assert.equal(Object.hasOwn(packageJson.dependencies, "@earendil-works/pi-coding-agent"), false);
    assert.equal(declaredExtensions().filter(path => path === "extensions/task-composition.ts").length, 1);
    assert.equal(declaredExtensions().includes("extensions/bash-unified.ts"), false);
    assert.equal(existsSync(join(root, "extensions/bash-unified.ts")), false);
    assert.equal(existsSync(join(root, "extensions/agent-tasks/src/index.ts")), true);
    assert.equal(existsSync(join(root, "extensions/agent-tasks/LICENSE.upstream")), true);
  });

  it("loads Clear Thinking once without helpers or personal configuration", () => {
    assert.equal(declaredExtensions().filter(path => path === "extensions/clear-thinking.ts").length, 1);
    assert.equal(declaredExtensions().some(path => path.startsWith("extensions/clear-thinking/")), false);
    assert.ok(existsSync(join(root, "extensions/clear-thinking/index.ts")));
    assert.equal(Object.hasOwn(preset.files, "clear-thinking.json"), false);
    for (const file of ["config.ts", "recovery.ts"]) assert.equal(existsSync(join(root, "extensions/clear-thinking", file)), false);
  });

  it("loads session naming once and removes its external counterpart", () => {
    assert.equal(declaredExtensions().filter(path => path === "extensions/session-name.ts").length, 1);
    assert.equal(declaredExtensions().some(path => path.startsWith("extensions/session-assist/")), false);
    assert.equal(Object.hasOwn(preset.packages, "npm:pi-session-name"), false);
    assert.equal(Object.hasOwn(preset.files, "session-name.json"), false);
  });

  it("loads Recap once and replaces its external package without managing personal model configuration", () => {
    assert.equal(declaredExtensions().filter(path => path === "extensions/recap.ts").length, 1);
    assert.equal(declaredExtensions().some(path => path.startsWith("extensions/session-assist/")), false);
    assert.equal(Object.hasOwn(preset.packages, "npm:@tifan/pi-recap"), false);
    assert.equal(Object.hasOwn(preset.files, "recap.json"), false);
    assert.equal(Object.hasOwn(preset.files, "pi-recap.json"), false);
  });

  it("loads Session CD once without its helper modules", () => {
    assert.equal(declaredExtensions().filter(path => path === "extensions/session-cd.ts").length, 1);
    assert.equal(declaredExtensions().some(path => path.startsWith("extensions/session-cd/")), false);
    assert.ok(existsSync(join(root, "extensions/session-cd", "controller.ts")));
  });

  it("loads Memory as a built-in extension and removes the external pi-memory package", () => {
    assert.equal(declaredExtensions().filter(path => path === "extensions/memory.ts").length, 1);
    assert.equal(Object.hasOwn(preset.packages, "npm:pi-memory"), false);
    assert.equal(Object.hasOwn(manifest, "tools"), false);
  });

  it("loads Present once through its thin entry without loading helper modules", () => {
    assert.equal(declaredExtensions().filter(path => path === "extensions/present.ts").length, 1);
    assert.equal(declaredExtensions().some(path => path.startsWith("extensions/present/")), false);
    assert.ok(existsSync(join(root, "extensions/present/index.ts")));
    assert.equal(preset.settings?.terminal?.showImages, false);
  });

  it("loads Trellis once through its thin entry and replaces the standalone pi-trellis package", () => {
    assert.equal(declaredExtensions().filter(path => path === "extensions/trellis.ts").length, 1);
    assert.equal(declaredExtensions().some(path => path.startsWith("extensions/trellis/")), false);
    assert.ok(existsSync(join(root, "extensions/trellis/index.ts")));
    assert.equal(Object.keys(preset.packages).some(source => /pi-trellis/.test(source)), false);
    // Trellis skills are conditional project resources, never static package skills.
    assert.equal(Object.hasOwn(manifest, "skills"), false);
  });

  it("ships the plugin-owned manual internally without an independent pi.skills declaration", () => {
    assert.equal(Object.hasOwn(manifest, "skills"), false);
    assert.equal(packageJson.name, "@akichase/my-pi-preset");
    assert.equal(packageJson.private, undefined);
    assert.equal(packageJson.publishConfig?.access, "public");
    assert.equal(packageJson.bin?.["my-pi-preset"], "scripts/cli.mjs");
    assert.equal(preset.packages["npm:@akichase/my-pi-preset"], "latest");
    for (const file of ["SKILL.md", "references/delegation.md", "references/workflow-api.md", "references/patterns.md"]) {
      assert.ok(existsSync(join(root, "extensions/agent-tasks/skills/subagents", file)), file);
    }
    const packed = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: root, encoding: "utf8" }))[0];
    const paths = new Set(packed.files.map((entry) => entry.path));
    for (const required of [
      "package.json",
      "pi-preset.json",
      "scripts/cli.mjs",
      "scripts/install.mjs",
      "scripts/sync.mjs",
      "extensions/agent-tasks/skills/subagents/SKILL.md",
      "extensions/agent-tasks/skills/subagents/references/delegation.md",
      "extensions/agent-tasks/skills/subagents/references/workflow-api.md",
      "extensions/agent-tasks/skills/subagents/references/patterns.md",
      "extensions/trellis/index.ts",
    ]) {
      assert.ok(paths.has(required), `packed tarball must include ${required}`);
    }
    for (const path of paths) {
      assert.equal(path.includes("__tests__"), false, `packed tarball must exclude tests: ${path}`);
      assert.equal(/^(\.trellis|\.pi|docs|local)\//.test(path), false, `packed tarball must exclude dev/doc path: ${path}`);
    }
  });

  it("covers the resource types this repo ships", () => {
    // A pi manifest switches off convention discovery for the types it does not list, so a
    // new skills/ or prompts/ directory is silently ignored until it is declared here.
    for (const type of ["skills", "prompts", "themes"]) {
      assert.ok(existsSync(join(root, type)) === false || Array.isArray(manifest[type]), `${type}/ exists but is not declared in pi.extensions' manifest`);
    }
  });
});
