import type { PathSegments } from "../shared/json-path/path.ts";

export type Target = "body" | "headers";
export type CompareMode = "equals" | "prefix" | "suffix" | "contains" | "regex" | "exists" | "not_exists" | "gt" | "gte" | "lt" | "lte";
export type OperationMode = "set" | "delete" | "merge" | "copy" | "move" | "append" | "prepend" | "remove" | "replace" | "regex_replace";

export interface TestCondition {
  kind: "test";
  path: PathSegments;
  mode: CompareMode;
  value?: unknown;
  regex?: RegExp;
}

export interface GroupCondition {
  kind: "all" | "any";
  conditions: readonly Condition[];
}

export type Condition = TestCondition | GroupCondition;

interface BaseOperation {
  target: Target;
  when?: Condition;
}

export interface ValueOperation extends BaseOperation {
  mode: "set" | "merge" | "append" | "prepend" | "remove";
  path: PathSegments;
  value: unknown;
  keepOrigin?: boolean;
}

export interface PathOperation extends BaseOperation {
  mode: "delete";
  path: PathSegments;
}

export interface TransferOperation extends BaseOperation {
  mode: "copy" | "move";
  from: PathSegments;
  to: PathSegments;
}

export interface ReplaceOperation extends BaseOperation {
  mode: "replace" | "regex_replace";
  path: PathSegments;
  from: string;
  to: string;
  regex?: RegExp;
}

export type Operation = ValueOperation | PathOperation | TransferOperation | ReplaceOperation;

export interface Rule {
  name: string;
  provider?: RegExp;
  model?: RegExp;
  operations: readonly Operation[];
}

export interface RequestScope {
  provider: string;
  model: string;
}
