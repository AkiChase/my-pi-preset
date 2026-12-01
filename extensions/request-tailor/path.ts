import { cloneJson, isObject } from "./json.ts";

const BLOCKED_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

export type PathSegments = readonly string[];

export function parsePath(path: string): PathSegments | undefined {
  if (typeof path !== "string" || path.length === 0 || path.length > 512 || path.startsWith(".") || path.endsWith(".") || path.includes("..")) return undefined;
  const segments = path.split(".");
  if (segments.some(segment => segment.length === 0 || BLOCKED_SEGMENTS.has(segment) || !/^(0|[1-9][0-9]*|-1)$/.test(segment) && !/^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(segment))) return undefined;
  return segments;
}

function arrayIndex(segment: string, length: number): number | undefined {
  if (!/^(0|[1-9][0-9]*|-1)$/.test(segment)) return undefined;
  const index = segment === "-1" ? length - 1 : Number(segment);
  return Number.isSafeInteger(index) && index >= 0 && index < length ? index : undefined;
}

function readChild(container: unknown, segment: string): { found: boolean; value?: unknown } {
  if (Array.isArray(container)) {
    const index = arrayIndex(segment, container.length);
    return index === undefined ? { found: false } : { found: true, value: container[index] };
  }
  if (isObject(container) && Object.hasOwn(container, segment)) return { found: true, value: container[segment] };
  return { found: false };
}

export function getPath(root: unknown, path: PathSegments): { found: boolean; value?: unknown } {
  let current = root;
  for (const segment of path) {
    const child = readChild(current, segment);
    if (!child.found) return { found: false };
    current = child.value;
  }
  return { found: true, value: current };
}

function childSlot(container: Record<string, unknown> | unknown[], segment: string, allowEnd = false): string | number | undefined {
  if (Array.isArray(container)) {
    if (/^(0|[1-9][0-9]*)$/.test(segment) && Number(segment) === container.length && allowEnd) return Number(segment);
    return arrayIndex(segment, container.length);
  }
  return segment;
}

export function setPath(root: Record<string, unknown>, path: PathSegments, value: unknown): boolean {
  let current: Record<string, unknown> | unknown[] = root;
  for (let depth = 0; depth < path.length - 1; depth++) {
    const segment = path[depth]!;
    const slot = childSlot(current, segment, true);
    if (slot === undefined) return false;
    let next = (current as Record<string | number, unknown>)[slot];
    if (!isObject(next) && !Array.isArray(next)) {
      next = /^(0|[1-9][0-9]*)$/.test(path[depth + 1]!) ? [] : {};
      (current as Record<string | number, unknown>)[slot] = next;
    }
    current = next as Record<string, unknown> | unknown[];
  }
  const last = path.at(-1)!;
  const slot = childSlot(current, last, true);
  if (slot === undefined) return false;
  (current as Record<string | number, unknown>)[slot] = cloneJson(value);
  return true;
}

export function deletePath(root: Record<string, unknown>, path: PathSegments): boolean {
  let current: unknown = root;
  for (const segment of path.slice(0, -1)) {
    const child = readChild(current, segment);
    if (!child.found) return false;
    current = child.value;
  }
  const last = path.at(-1)!;
  if (Array.isArray(current)) {
    const index = arrayIndex(last, current.length);
    if (index === undefined) return false;
    current.splice(index, 1);
    return true;
  }
  if (!isObject(current) || !Object.hasOwn(current, last)) return false;
  delete current[last];
  return true;
}
