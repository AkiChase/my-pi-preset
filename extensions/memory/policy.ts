export class MemoryError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "MemoryError";
  }
}

export function fail(code: string, message: string): never {
  throw new MemoryError(code, message);
}

const SECRET_RULES: readonly [string, RegExp][] = [
  ["private-key", /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED |DSA )?PRIVATE KEY-----/],
  ["api-token", /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{16,})\b/],
  ["oauth-link", /(?:accounts\.feishu\.cn\/oauth\/v1\/device\/verify|open\.feishu\.cn\/open-apis\/authen)/i],
  ["credential-assignment", /\b(?:api[_-]?key|password|secret|app[_-]?secret|client[_-]?secret|access[_-]?token|refresh[_-]?token)\s*[:=]\s*["']?[^\s"']{8,}/i],
];

/** Reject obvious secrets, private keys, tokens, or credential assignments without echoing values. */
export function checkSecrets(text: string): void {
  if (!text) return;
  for (const [rule, pattern] of SECRET_RULES) {
    if (pattern.test(text)) {
      fail("secret", `Memory rejected by secret rule: ${rule}. Values are not displayed.`);
    }
  }
}
