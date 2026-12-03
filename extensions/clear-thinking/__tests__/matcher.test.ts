import assert from "node:assert/strict";
import { it } from "node:test";
import { matchSignatureError, normalizeError } from "../matcher.ts";

it("matches reported signatures and approved semantic variants without requiring an HTTP status", () => {
    const positive = [
        "Invalid `signature` in `thinking` block", "Thinking signature verification failed", "Reasoning signature is malformed",
        "Corrupted thinking signature", "thinking.signature: Field required", "thinking.signature.str: Input should be a valid string",
        "Missing required field: thinking.signature", "Function call is missing a thought_signature in functionCall parts.",
        "Invalid thought signature.", "Corrupted thought signature.", "The encrypted content abc could not be verified.",
        "Could not decrypt the provided encrypted_content.", "Encrypted content could not be decrypted or parsed.",
        "invalid_encrypted_content", "thinking_signature_invalid",
        "thinking or redacted_thinking blocks in the latest assistant message cannot be modified. These blocks must remain as they were.",
        '400 {"type":"error","error":{"type":"invalid_request_error","message":"Invalid `signature` in `thinking` block"}}',
        'Provider failure: {"message":"thinking.signature.str: Input should be a valid string"}',
        'Invalid \\u0060signature\\u0060 in \\u0060thinking\\u0060 block',
    ];
    for (const text of positive) {
        assert.ok(matchSignatureError(text), text);
        assert.ok(matchSignatureError(text.toUpperCase()), text.toUpperCase());
        assert.ok(matchSignatureError(text.replaceAll(" ", "\\n")), text);
    }
});

it("rejects generic, authentication, passback, structural and unrelated errors", () => {
    const negative = [
        "", "Invalid signature", "JWT signature verification failed", "Invalid API request signature",
        "Authentication token signature is invalid", "Missing reasoning_content",
        "The content[].thinking in the thinking mode must be passed back to the API",
        "all messages must have non-empty content", "Expected thinking or redacted_thinking, but found text",
        "messages.1.content.0.thinking: each thinking block must contain thinking",
        "rate limit exceeded", "Connection timed out", "Network error", "thinking is disabled",
        '{"type":"invalid_request_error","message":"thinking.signature is unsupported"}',
        `Invalid signature ${"x".repeat(400)} thinking block`,
    ];
    for (const text of negative) assert.equal(matchSignatureError(text), undefined, text);
});

it("normalizes camelCase, delimiters and JSON escapes without mutating input", () => {
    const text = "Function call is missing a thoughtSignature\\n";
    assert.equal(normalizeError(text), "function call is missing a thought signature");
    assert.equal(matchSignatureError(text), "missing-signature");
    assert.equal(text, "Function call is missing a thoughtSignature\\n");
});

it("qualifies the actual thinking signature rather than unrelated auth, fields or sentences", () => {
    for (const text of [
        "API request failed: Invalid thinking signature",
        "JWT signature is invalid; Reasoning signature is malformed",
        "Authorization accepted. The encrypted content abc could not be verified.",
        "Invalid signature in reasoning block", "Reasoning signature could not be verified", "Thinking signature mismatch",
        "thoughtSignature: expected a string", "thinking.signature.str: required field",
        "Signature verification failed for thinking block", "Signature mismatch in reasoning block",
        "Thinking block contains an invalid signature", "Function call is missing a required thought signature",
    ]) assert.ok(matchSignatureError(text), text);
    for (const text of [
        "Invalid token. Thinking signature is valid.",
        "Reasoning is enabled; Invalid signature",
        '{"status":"invalid","message":"thinking signature is unsupported"}',
        "Invalid model requested with thinking signature enabled",
        "JWT thinking mode: invalid access token signature",
        "Encrypted content is available; payload could not be verified",
        "Thinking signature is valid but the request is malformed",
    ]) assert.equal(matchSignatureError(text), undefined, text);
});
