import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isObject } from "../shared/json-path/json.ts";
import { parsePath } from "../shared/json-path/path.ts";
import type { PathSegments } from "../shared/json-path/path.ts";
import type { CompareMode, Condition, Operation, OperationMode, Rule, Target, TestCondition } from "./types.ts";

export const CONFIG_FILENAME = "request-tailor.json";

export class ConfigError extends Error {}

function fail(location: string, message: string): never {
  throw new ConfigError(`${location}: ${message}`);
}

function object(value: unknown, location: string): Record<string, unknown> {
  if (!isObject(value)) fail(location, "expected an object");
  return value;
}

function keys(value: Record<string, unknown>, allowed: readonly string[], location: string): void {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(location, `unknown field ${JSON.stringify(key)}`);
}

function text(value: unknown, location: string): string {
  if (typeof value !== "string" || value.trim() === "") fail(location, "expected a non-empty string");
  return value;
}

function jsonValue(value: unknown, location: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => jsonValue(item, `${location}[${index}]`));
    return;
  }
  if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (["__proto__", "prototype", "constructor"].includes(key)) fail(location, `unsafe key ${JSON.stringify(key)}`);
      jsonValue(item, `${location}.${key}`);
    }
    return;
  }
  fail(location, "expected a JSON value");
}

function compilePattern(value: unknown, location: string): RegExp {
  const pattern = text(value, location);
  try {
    return new RegExp(pattern, "u");
  } catch (error) {
    fail(location, `invalid regex: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function condition(value: unknown, location: string): Condition {
  const input = object(value, location);
  if (Object.hasOwn(input, "all") && Object.hasOwn(input, "any")) fail(location, "all and any are mutually exclusive");
  if (Object.hasOwn(input, "all") || Object.hasOwn(input, "any")) {
    const kind = Object.hasOwn(input, "all") ? "all" : "any";
    keys(input, ["all", "any"], location);
    const list = input[kind];
    if (!Array.isArray(list)) fail(location, `${kind} must be an array`);
    return { kind, conditions: list.map((item, index) => condition(item, `${location}.${kind}[${index}]`)) };
  }
  keys(input, ["path", "mode", "value"], location);
  const path = parsePath(text(input.path, `${location}.path`));
  if (!path) fail(`${location}.path`, "invalid or unsafe JSON path");
  const mode = text(input.mode, `${location}.mode`) as CompareMode;
  const modes: readonly string[] = ["equals", "prefix", "suffix", "contains", "regex", "exists", "not_exists", "gt", "gte", "lt", "lte"];
  if (!modes.includes(mode)) fail(`${location}.mode`, `unsupported comparison ${JSON.stringify(mode)}`);
  if (mode === "exists" || mode === "not_exists") {
    if (Object.hasOwn(input, "value")) fail(location, `${mode} does not accept value`);
    return { kind: "test", path, mode };
  }
  if (!Object.hasOwn(input, "value")) fail(location, "missing value");
  jsonValue(input.value, `${location}.value`);
  if (["prefix", "suffix", "contains", "regex"].includes(mode) && typeof input.value !== "string") fail(`${location}.value`, "expected a string");
  if (["gt", "gte", "lt", "lte"].includes(mode) && typeof input.value !== "number") fail(`${location}.value`, "expected a number");
  const result: TestCondition = { kind: "test", path, mode, value: input.value };
  if (mode === "regex") result.regex = compilePattern(input.value, `${location}.value`);
  return result;
}

const OPERATION_MODES: readonly OperationMode[] = ["set", "delete", "merge", "copy", "move", "append", "prepend", "remove", "replace", "regex_replace"];

function lowerCondition(input: Condition, target: Target): Condition {
  if (input.kind !== "test") return { kind: input.kind, conditions: input.conditions.map(item => lowerCondition(item, target)) };
  return target === "headers" ? { ...input, path: input.path.map(segment => segment.toLowerCase()) } : input;
}

function headerPath(path: PathSegments, location: string): void {
  if (path.length !== 1 || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(path[0]!)) fail(location, "invalid HTTP header name");
}

function headerValue(value: string, location: string): void {
  if (/[\r\n\0]/.test(value)) fail(location, "header values must be single-line text without NUL");
}

function operation(value: unknown, location: string): Operation {
  const input = object(value, location);
  const mode = text(input.mode, `${location}.mode`) as OperationMode;
  if (!OPERATION_MODES.includes(mode)) fail(`${location}.mode`, `unsupported operation ${JSON.stringify(mode)}`);
  const target = text(input.target, `${location}.target`) as Target;
  if (target !== "body" && target !== "headers") fail(`${location}.target`, "expected body or headers");
  const common = ["mode", "target", "when"];
  if (mode === "copy" || mode === "move") {
    keys(input, [...common, "from", "to"], location);
    const from = parsePath(text(input.from, `${location}.from`));
    const to = parsePath(text(input.to, `${location}.to`));
    if (!from || !to) fail(location, "invalid or unsafe from/to path");
    if (target === "headers") { headerPath(from, `${location}.from`); headerPath(to, `${location}.to`); }
    const when = Object.hasOwn(input, "when") ? lowerCondition(condition(input.when, `${location}.when`), target) : undefined;
    return { mode, target, from: target === "headers" ? from.map(segment => segment.toLowerCase()) : from, to: target === "headers" ? to.map(segment => segment.toLowerCase()) : to, ...(when ? { when } : {}) };
  }
  const fields = mode === "replace" || mode === "regex_replace" ? [...common, "path", "from", "to"]
    : mode === "delete" ? [...common, "path"] : [...common, "path", "value", "keep_origin"];
  keys(input, fields, location);
  const path = parsePath(text(input.path, `${location}.path`));
  if (!path) fail(`${location}.path`, "invalid or unsafe JSON path");
  const when = Object.hasOwn(input, "when") ? lowerCondition(condition(input.when, `${location}.when`), target) : undefined;
  const operationPath = target === "headers" ? path.map(segment => segment.toLowerCase()) : path;
  if (target === "headers") {
    headerPath(operationPath, `${location}.path`);
    if (mode === "merge") fail(location, "merge is only supported for body objects");
  }
  if (mode === "delete") return { mode, target, path: operationPath, ...(when ? { when } : {}) };
  if (mode === "replace" || mode === "regex_replace") {
    const from = text(input.from, `${location}.from`);
    const to = text(input.to, `${location}.to`);
    if (target === "headers") { headerValue(from, `${location}.from`); headerValue(to, `${location}.to`); }
    const regex = mode === "regex_replace" ? compilePattern(from, `${location}.from`) : undefined;
    return { mode, target, path: operationPath, from, to, ...(regex ? { regex } : {}), ...(when ? { when } : {}) };
  }
  if (!Object.hasOwn(input, "value")) fail(location, "missing value");
  jsonValue(input.value, `${location}.value`);
  if (target === "headers") {
    if (typeof input.value !== "string") fail(`${location}.value`, "header operations require a string value");
    headerValue(input.value, `${location}.value`);
  }
  if (target === "headers" && (mode === "prepend" || mode === "remove")) fail(location, `${mode} is only supported for body arrays/strings`);
  if (mode === "merge" && !isObject(input.value)) fail(`${location}.value`, "merge requires an object");
  if (Object.hasOwn(input, "keep_origin")) {
    if (typeof input.keep_origin !== "boolean") fail(`${location}.keep_origin`, "expected a boolean");
    if (mode !== "set" && mode !== "merge") fail(location, "keep_origin is only supported for set and merge");
  }
  return { mode, target, path: operationPath, value: input.value, ...(Object.hasOwn(input, "keep_origin") ? { keepOrigin: input.keep_origin as boolean } : {}), ...(when ? { when } : {}) };
}

export function parseConfig(value: unknown): Rule[] {
  if (isObject(value)) {
    keys(value, ["rules"], "config");
    value = value.rules;
  }
  if (!Array.isArray(value)) fail("config", "expected an array of rules or an object containing rules");
  return value.map((item, ruleIndex) => {
    const location = `rules[${ruleIndex}]`;
    const input = object(item, location);
    keys(input, ["name", "when", "operations"], location);
    const name = text(input.name, `${location}.name`);
    if (!Array.isArray(input.operations) || input.operations.length === 0) fail(`${location}.operations`, "expected a non-empty array");
    let provider: RegExp | undefined;
    let model: RegExp | undefined;
    if (Object.hasOwn(input, "when")) {
      const when = object(input.when, `${location}.when`);
      keys(when, ["provider", "model"], `${location}.when`);
      if (Object.hasOwn(when, "provider")) provider = compilePattern(when.provider, `${location}.when.provider`);
      if (Object.hasOwn(when, "model")) model = compilePattern(when.model, `${location}.when.model`);
    }
    return { name, ...(provider ? { provider } : {}), ...(model ? { model } : {}), operations: input.operations.map((item, index) => operation(item, `${location}.operations[${index}]`)) };
  });
}

export type ConfigLoader = (agentDir?: string) => Rule[];

export function loadConfig(agentDir = getAgentDir()): Rule[] {
  let source: string;
  try {
    source = readFileSync(join(agentDir, CONFIG_FILENAME), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ConfigError(`${CONFIG_FILENAME}: ${error instanceof Error ? error.message : String(error)}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw new ConfigError(`${CONFIG_FILENAME}: invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return parseConfig(value);
  } catch (error) {
    if (error instanceof ConfigError) throw new ConfigError(`${CONFIG_FILENAME}: ${error.message}`);
    throw error;
  }
}

export type RegisterRequestTailor = (pi: ExtensionAPI, load?: ConfigLoader) => void;
