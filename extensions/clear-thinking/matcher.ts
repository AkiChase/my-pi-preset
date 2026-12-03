export type SignatureErrorKind = "thinking-signature" | "missing-signature" | "thought-signature" | "encrypted-content" | "modified-thinking";

/** Normalize only a private matching copy; the original provider error is never changed. */
export function normalizeError(text: string): string {
    return text.replace(/\\u([\da-f]{4})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
        .replace(/\\[nrt]/gi, " ").replace(/\\["\\]/g, " ")
        .replace(/thoughtsignature/gi, "thought signature").toLowerCase()
        .replace(/thought[_\s]+signature/g, "thought signature")
        .replace(/encrypted[_\s]+content/g, "encrypted content")
        .replace(/redacted[_\s]+thinking/g, "redacted thinking")
        .replace(/[`"']/g, " ").replace(/\s+/g, " ").trim();
}

const failure = "(?:invalid|malformed|corrupted|verification failed|could not be verified|mismatch)";
const missing = "(?:missing|field required|required field|input should be a valid string|expected a string)";
const thinkingSignature = "(?:(?:thinking|reasoning)(?:\\s+block)?[\\s.]+signature|signature\\s+(?:in|of|for|from)\\s+(?:the\\s+)?(?:thinking|reasoning)(?:\\s+block)?)";

/** Keep sentence/JSON-field boundaries and require failure words to qualify the actual subject. */
function related(fragment: string, subject: string, problem: string): boolean {
    const prefix = `${problem}\\s*[:=-]?\\s*(?:(?:the|a|an)\\s+)?(?:(?:provided|required)\\s+)?${subject}`;
    const suffix = `${subject}(?:\\.str)?\\s*[:=-]?\\s*(?:(?:is|was)\\s+)?${problem}`;
    return [...fragment.matchAll(new RegExp(`\\b(?:${prefix}|${suffix})\\b`, "g"))].some(hit => hit[0].length <= 256);
}

function fragments(text: string): string[] {
    // A dot in thinking.signature.str is a path, not a sentence separator.
    return text.split(/[{};,!?]|\.(?=\s|$)|\b(?:but|however)\b/).map(part => part.trim());
}

export function matchSignatureError(errorMessage: string): SignatureErrorKind | undefined {
    const text = normalizeError(errorMessage);
    if (!text) return undefined;
    for (const fragment of fragments(text)) {
        // The explicit error identifiers are independently meaningful, even in an auth wrapper.
        if (/\b(?:invalid[_ ]encrypted content|thinking_signature_invalid)\b/.test(fragment)) return "encrypted-content";
        if (related(fragment, "encrypted content(?:\\s+[^\\s:]+)?", "(?:could not be verified|could not be decrypted|could not be parsed|could not decrypt|failed to decrypt)")) return "encrypted-content";
        if (related(fragment, "thought signature", "(?:invalid|corrupted)")) return "thought-signature";
        if (related(fragment, "(?:thinking\\s*\\.\\s*signature|thought signature)", missing)) return "missing-signature";
        if (related(fragment, thinkingSignature, failure) ||
            /\bsignature\s+(?:verification failed|could not be verified|mismatch)\s+(?:in|of|for|from)\s+(?:the\s+)?(?:thinking|reasoning)(?:\s+block)?\b/.test(fragment) ||
            /\b(?:thinking|reasoning)(?:\s+block)?\s+(?:has|contains)\s+(?:an?\s+)?(?:invalid|malformed|corrupted)\s+signature\b/.test(fragment)) return "thinking-signature";
        if (/\b(?:thinking|redacted thinking)\b[^{};,!?]{0,220}\bcannot be modified\b/.test(fragment)) return "modified-thinking";
    }
    return undefined;
}
