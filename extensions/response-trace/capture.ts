/** Select configured response headers without depending on their capitalization. */
export function pickHeaders(names: readonly string[], headers: Record<string, string>): Record<string, string> | undefined {
    const normalized = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
    const selected: Record<string, string> = {};
    for (const name of names) {
        const value = normalized.get(name.toLowerCase());
        if (value !== undefined) selected[name] = value;
    }
    return Object.keys(selected).length > 0 ? selected : undefined;
}
