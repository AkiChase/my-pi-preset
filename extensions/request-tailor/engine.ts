import { cloneJson, isObject, jsonEqual, mergeObjects } from "../shared/json-path/json.ts";
import { deletePath, getPath, setPath } from "../shared/json-path/path.ts";
import type { Condition, Operation, RequestScope, Rule, Target, TestCondition } from "./types.ts";

function test(condition: TestCondition, root: Record<string, unknown>): boolean {
  const actual = getPath(root, condition.path);
  if (condition.mode === "exists") return actual.found;
  if (condition.mode === "not_exists") return !actual.found;
  if (!actual.found) return false;
  if (condition.mode === "equals") return jsonEqual(actual.value, condition.value);
  if (condition.mode === "regex") return typeof actual.value === "string" && condition.regex!.test(actual.value);
  if (["gt", "gte", "lt", "lte"].includes(condition.mode)) {
    if (typeof actual.value !== "number" || typeof condition.value !== "number") return false;
    if (condition.mode === "gt") return actual.value > condition.value;
    if (condition.mode === "gte") return actual.value >= condition.value;
    if (condition.mode === "lt") return actual.value < condition.value;
    return actual.value <= condition.value;
  }
  if (typeof actual.value !== "string" || typeof condition.value !== "string") return false;
  if (condition.mode === "prefix") return actual.value.startsWith(condition.value);
  if (condition.mode === "suffix") return actual.value.endsWith(condition.value);
  return actual.value.includes(condition.value);
}

function matches(condition: Condition | undefined, root: Record<string, unknown>): boolean {
  if (!condition) return true;
  if (condition.kind === "test") return test(condition, root);
  if (condition.kind === "all") return condition.conditions.every(item => matches(item, root));
  return condition.conditions.some(item => matches(item, root));
}

function ruleMatches(rule: Rule, scope: RequestScope): boolean {
  if (rule.provider) {
    rule.provider.lastIndex = 0;
    if (!rule.provider.test(scope.provider)) return false;
  }
  if (rule.model) {
    rule.model.lastIndex = 0;
    if (!rule.model.test(scope.model)) return false;
  }
  return true;
}

function headerParts(value: string): string[] {
  return value.split(",").map(item => item.trim()).filter(Boolean);
}

function applyValueOperation(root: Record<string, unknown>, operation: Extract<Operation, { mode: "set" | "merge" | "append" | "prepend" | "remove" }>, target: Target): void {
  if (operation.keepOrigin && getPath(root, operation.path).found) return;
  if (operation.mode === "set" || operation.mode === "merge") {
    if (operation.mode === "merge") {
      const current = getPath(root, operation.path);
      if (current.found && isObject(current.value) && isObject(operation.value)) mergeObjects(current.value, operation.value);
      else if (!current.found) setPath(root, operation.path, operation.value);
      return;
    }
    setPath(root, operation.path, operation.value);
    return;
  }
  const current = getPath(root, operation.path);
  if (!current.found) {
    if (operation.mode === "append") setPath(root, operation.path, target === "headers" ? operation.value : [operation.value]);
    return;
  }
  if (Array.isArray(current.value) && (operation.mode === "append" || operation.mode === "prepend" || operation.mode === "remove")) {
    if (operation.mode === "remove") {
      const index = current.value.findIndex(item => jsonEqual(item, operation.value));
      if (index >= 0) current.value.splice(index, 1);
    } else if (!current.value.some(item => jsonEqual(item, operation.value))) {
      if (operation.mode === "append") current.value.push(cloneJson(operation.value));
      else current.value.unshift(cloneJson(operation.value));
    }
    return;
  }
  if (typeof current.value !== "string" || typeof operation.value !== "string") return;
  if (target === "headers" && operation.mode === "append") {
    const values = headerParts(current.value);
    for (const item of headerParts(operation.value)) if (!values.includes(item)) values.push(item);
    setPath(root, operation.path, values.join(","));
  } else if (operation.mode === "append") setPath(root, operation.path, current.value + operation.value);
  else if (operation.mode === "prepend") setPath(root, operation.path, operation.value + current.value);
  else if (operation.mode === "remove" && current.value === operation.value) deletePath(root, operation.path);
}

function applyOperation(root: Record<string, unknown>, operation: Operation, target: Target): void {
  if (!matches(operation.when, root)) return;
  if (operation.mode === "copy" || operation.mode === "move") {
    const source = getPath(root, operation.from);
    if (!source.found) return;
    if (operation.mode === "move") {
      if (operation.from.join(".") === operation.to.join(".")) return;
      deletePath(root, operation.from);
    }
    setPath(root, operation.to, source.value);
    return;
  }
  if (operation.mode === "delete") {
    deletePath(root, operation.path);
    return;
  }
  if (operation.mode === "replace" || operation.mode === "regex_replace") {
    const current = getPath(root, operation.path);
    if (!current.found || typeof current.value !== "string") return;
    const value = operation.mode === "replace" ? current.value.replaceAll(operation.from, operation.to)
      : current.value.replace(operation.regex!, operation.to);
    setPath(root, operation.path, value);
    return;
  }
  if ("value" in operation) applyValueOperation(root, operation, target);
}

export interface ApplyResult {
  value: Record<string, unknown>;
  changed: boolean;
}

export function applyRules(input: Record<string, unknown>, target: Target, rules: readonly Rule[], scope: RequestScope): ApplyResult {
  const value = cloneJson(input);
  for (const rule of rules) {
    if (!ruleMatches(rule, scope)) continue;
    for (const operation of rule.operations) if (operation.target === target) applyOperation(value, operation, target);
  }
  return { value, changed: !jsonEqual(input, value) };
}

export function normalizeHeaders(input: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(input)) result[name.toLowerCase()] = value;
  return result;
}
