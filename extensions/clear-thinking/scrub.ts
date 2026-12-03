type ObjectValue = Record<string, unknown>;
interface Property { name: string; start: number; end: number; value: Node }
interface Node { start: number; end: number; properties?: Property[]; items?: Node[] }
export interface CleanupCounts { thinkingBlocks: number; redactedBlocks: number; toolCallSignatures: number; affectedEntries: number; branches: number }
export interface CleanupPlan { text: string; sessionId: string; entries: ObjectValue[]; counts: CleanupCounts }
const object = (value: unknown): value is ObjectValue => value !== null && typeof value === "object" && !Array.isArray(value);

/** Index JSON spans so retained numbers, strings and unknown fields never round-trip through JS. */
function spans(source: string): Node {
    let at = 0;
    const skip = () => { while (/\s/.test(source[at] ?? "") && at < source.length) at++; };
    const stringEnd = () => {
        at++;
        while (at < source.length) {
            const char = source[at++];
            if (char === "\\") at++;
            else if (char === '"') return;
        }
        throw new Error("Unterminated JSON string");
    };
    function value(): Node {
        skip();
        const start = at;
        const char = source[at];
        if (char === "{") {
            at++; skip();
            const properties: Property[] = [];
            const names = new Set<string>();
            while (source[at] !== "}") {
                const keyStart = at;
                stringEnd();
                const name = JSON.parse(source.slice(keyStart, at)) as string;
                if (names.has(name)) throw new Error("Duplicate JSON property");
                names.add(name);
                skip(); at++; // Colon; JSON.parse has already validated the syntax.
                const child = value();
                properties.push({ name, start: keyStart, end: child.end, value: child });
                skip();
                if (source[at] !== ",") break;
                at++; skip();
            }
            at++;
            return { start, end: at, properties };
        }
        if (char === "[") {
            at++; skip();
            const items: Node[] = [];
            while (source[at] !== "]") {
                items.push(value()); skip();
                if (source[at] !== ",") break;
                at++; skip();
            }
            at++;
            return { start, end: at, items };
        }
        if (char === '"') stringEnd();
        else while (at < source.length && !/[\s,\]}]/.test(source[at])) at++;
        return { start, end: at };
    }
    return value();
}
const field = (node: Node, name: string) => node.properties?.find(property => property.name === name)?.value;

function parseLine(line: string, number: number): { entry: ObjectValue; node: Node } {
    try {
        const entry: unknown = JSON.parse(line);
        if (!object(entry)) throw new Error("Expected an object");
        return { entry, node: spans(line) };
    } catch {
        // Do not include original session data in diagnostics.
        throw new Error(`Invalid session JSONL at line ${number}`);
    }
}

export function planCleanup(text: string): CleanupPlan {
    const lines = text.split(/(?<=\n)/);
    const records: { entry: ObjectValue; node: Node; line: string; index: number }[] = [];
    for (const [index, line] of lines.entries()) {
        if (!line.trim()) continue;
        records.push({ ...parseLine(line, index + 1), line, index });
    }
    const header = records[0]?.entry;
    if (!header || header.type !== "session" || header.version !== 3 || typeof header.id !== "string" || !header.id ||
        typeof header.cwd !== "string" || typeof header.timestamp !== "string") {
        throw new Error("Expected a version 3 Pi session file");
    }
    const byId = new Map<string, ObjectValue>();
    const parents = new Set<string>();
    for (const { entry } of records.slice(1)) {
        if (entry.type === "session" || typeof entry.type !== "string" || typeof entry.id !== "string" || !entry.id || byId.has(entry.id) ||
            !(entry.parentId === null || (typeof entry.parentId === "string" && byId.has(entry.parentId))) || typeof entry.timestamp !== "string") {
            throw new Error("Invalid session entry or parent chain");
        }
        byId.set(entry.id, entry);
        if (typeof entry.parentId === "string") parents.add(entry.parentId);
    }
    const counts: CleanupCounts = { thinkingBlocks: 0, redactedBlocks: 0, toolCallSignatures: 0, affectedEntries: 0,
        branches: [...byId.keys()].filter(id => !parents.has(id)).length };
    for (const { entry, node, line, index } of records.slice(1)) {
        let content: unknown;
        let contentNode: Node | undefined;
        if (entry.type === "message") {
            if (!object(entry.message) || typeof entry.message.role !== "string") throw new Error("Invalid session message");
            if (entry.message.role !== "assistant") continue;
            content = entry.message.content;
            contentNode = field(field(node, "message")!, "content");
            if (!Array.isArray(content)) throw new Error("Invalid assistant content");
        } else if (entry.type === "context_edit") {
            const target = typeof entry.targetId === "string" ? byId.get(entry.targetId) : undefined;
            const editable = target && (target.type === "custom_message" || (target.type === "message" && object(target.message) &&
                ["user", "assistant", "toolResult"].includes(String(target.message.role))));
            let ancestor = typeof entry.parentId === "string" ? byId.get(entry.parentId) : undefined;
            while (ancestor && ancestor !== target) ancestor = typeof ancestor.parentId === "string" ? byId.get(ancestor.parentId) : undefined;
            if (!editable || !ancestor) throw new Error("Invalid context edit target");
            if (entry.replacement === null) continue;
            if (!object(entry.replacement) || !(typeof entry.replacement.content === "string" || Array.isArray(entry.replacement.content))) {
                throw new Error("Invalid context edit replacement");
            }
            if (target.type !== "message" || !object(target.message) || target.message.role !== "assistant") continue;
            content = entry.replacement.content;
            if (typeof content === "string") continue;
            if (!Array.isArray(content)) throw new Error("Invalid context edit content");
            contentNode = field(field(node, "replacement")!, "content");
        } else continue;
        if (!contentNode?.items || !Array.isArray(content)) throw new Error("Invalid content array");
        let changed = false;
        const kept: string[] = [];
        for (const [position, block] of content.entries()) {
            if (!object(block) || typeof block.type !== "string") throw new Error("Invalid assistant content block");
            const blockNode = contentNode.items[position];
            if (block.type === "thinking") {
                counts.thinkingBlocks++;
                if (block.redacted === true) counts.redactedBlocks++;
                changed = true;
                continue;
            }
            if (block.type === "toolCall" && Object.hasOwn(block, "thoughtSignature")) {
                const properties = blockNode.properties!.filter(property => property.name !== "thoughtSignature");
                kept.push(`{${properties.map(property => line.slice(property.start, property.end)).join(",")}}`);
                counts.toolCallSignatures++; changed = true;
            } else kept.push(line.slice(blockNode.start, blockNode.end));
        }
        if (changed) {
            lines[index] = `${line.slice(0, contentNode.start)}[${kept.join(",")}]${line.slice(contentNode.end)}`;
            counts.affectedEntries++;
        }
    }
    return { text: lines.join(""), sessionId: header.id, entries: records.slice(1).map(record => record.entry), counts };
}

export function hasCleanup(counts: CleanupCounts): boolean {
    return counts.thinkingBlocks > 0 || counts.toolCallSignatures > 0;
}
