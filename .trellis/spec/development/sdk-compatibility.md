# SDK Compatibility Boundaries

## 1. Scope / Trigger

SDK upgrades may change public imports, required render/exec fields, host fixture state and persistence semantics. Diagnose loader failures separately from product behavior before altering execution/UI owners.

## 2. Signatures

Import `Type`, `Static` and `TSchema` from host-provided `typebox`; keep `StringEnum` and AI utilities in `pi-ai`. `ExecResult.truncated: boolean` is independent of `killed`. Forward complete SDK `MessageRenderOptions`/`ToolRenderContext`, including injected `keyText` and `keyHint`; do not replace them with global hints in production.

## 3. Contracts

Keep schema JSON unchanged when changing its builder import. A validated tool boundary may accept `unknown` but must parse before capability effects; an SDK `StringEnum`/TypeBox inference mismatch is not permission to bypass validation.

Model tool schemas never use the JSON `null` type, including nested objects, numbers and booleans. Some providers encode a model's `null` as the string `"null"`, which passes a string branch as a real value. Every field stays required with `additionalProperties: false`; controls use two string sentinels from `extensions/shared/tool-arguments.ts`:

| Sentinel | Meaning | Builders |
| --- | --- | --- |
| `"null"` | Not applicable, nothing selected, unset | `sentinelString`, `nullableEnum`, `integerString(["null"])`, `nullableObject` |
| `"default"` | Use the configured or built-in default | `defaultableEnum`, `integerString(["default"])`, `sentinelString` with a defaultable spec |

Do not introduce per-field sentinels (`"none"`, `"all"`, `"tail"`, `"new"`) or use `""` as a sentinel. Former boolean controls are semantic enums whose field name is a dimension noun (`execution: foreground|background`), not a yes/no name with non-boolean values. Optional integers are decimal strings parsed with their original bounds; optional arrays use `[]`.

`parseControls()` separates sentinels from real values; each tool then applies branch rules: a field that does not apply to the current mode/action accepts only `"null"` (`rejectInapplicable`); a defaultable field that applies treats `"null"` and `"default"` alike; a required field rejects sentinels as missing (`requireValue`). Sentinels mean something only on declared control fields; elsewhere `"null"` is literal text. pi coerces JSON `null` to `"null"` before validation; direct parser calls with JSON `null` reject with a field-specific hint.

The convention covers model tool entry points only. Agent frontmatter, workflow `agent()` options, RPC and manager options and persisted configuration keep their own names; tool parsers map new fields to those contracts.

`preserveHandoff` temporarily suppresses only redundant writes equal to the live editor's displayed `getText()` or optional `getExpandedText()` during synchronous same-instance handoff. Distinct text forwards, and descriptor restoration returns normal `setText` behavior.

## Persisted System / Startup Boundary

Use public `sessionManager.getBranch()` and `pi-ai` system replay for structurally identified preset sections/startup records. Replay from the latest public compaction system checkpoint when present: appending its already accumulated opaque content to the entire pre-compaction system history duplicates contracts. This observation does not authorize history reconstruction or mutation.

`ExtensionCommandContext.getSystemPromptOptions()` supplies base construction inputs, not the effective per-turn tool context. Compare public replay text with `ctx.getSystemPrompt()` before removing identifiable owned data; a disagreement must explicitly refuse unsafe extraction, not trigger regex cleansing, private assembler access or silent loss of opaque instructions. Unknown/unstructured source content remains opaque. New child startup uses public non-streaming ordinary appends and verifies each part on the selected branch before execution; metadata is delivery evidence only. Resume keeps startup snapshots without rereading bodies, while current rules/loadout and execution authority retain their existing live checks.

## 4. Validation / Failure Matrix

Required missing/undefined properties without defaults reject, including sentinel controls; a sentinel must be written explicitly, omission never supplies it. JSON `null`, `""` in a control, `"default"` in a nullable-only enum or integer field and any non-`"null"` value in an inapplicable field reject with the field name and the expected sentinel. Caller envelopes remain unchanged and refusals have zero origin/job effects.

SDK1.5.1 failed persistent appends roll back entries/index/leaf. Preserve conservative unconfirmed handling for a non-atomic tolerated host rather than assuming every host rolls back.

## 5. Good / Base / Bad Cases

- Base: fixtures return `{ code: 0, stdout: "", stderr: "", killed: false, truncated: false }`.
- Good: a host handoff passes expanded collapsed-paste text but leaves the live cursor/paste/history intact.
- Bad: add schema defaults for required fields to make stale tests pass, or globally ignore repeated `setText` after the handoff lease ends.

## 6. Tests Required

Actual SDK editor/reset/overlay/Footer fixture hosts provide their dialog/overlay registries and delegate to SDK methods, never copy their algorithms. Runtime quit `dispose()` must wait for `modelRuntime.settleCredentialWrites()` after abort/shutdown/session disposal; replacements preserve their actual ordering without that wait.

Exercise public loader/schema identity, required refusal/nonmutation/zero effects, handoff rollback/restoration, actual atomic EISDIR rollback and separately identified non-atomic fake-host protection. Concrete coverage lives in `agent-tasks/__tests__/tool-waits.test.ts`, `worktree-lifecycle.test.ts`, `beautify/__tests__/editor.test.ts`, `task-ui/__tests__/sdk-runtime.test.ts`, the registered Process/Memory scalar suites and `session-assist/recap/__tests__/sdk-runtime.test.ts`. See [testing](../testing/index.md) for isolation and evidence boundaries.

## 7. Wrong vs Correct

Wrong: suppress a real collapsed-paste regression by adjusting cursor expectations or use an external Type export shim as acceptance.

Correct: adapt the transient public-text guard, retain the failing state-preservation assertions, and pass the installed SDK's unshimmed checks plus natural-exit lifecycle suites. These are not physical terminal/IME or bundled-launcher acceptance.

## Scenario: Destructive Same-Session Reopen

> **Accepted Clear Thinking compatibility limit:** Public `isIdle()` / `waitForIdle()` omits already-pending input preparation; `hasPendingMessages()` sees queues only. The user explicitly chose the official `waitForIdle()` contract and accepted this rare gap for Clear Thinking, rather than additional preflight detection or SDK changes. Do not claim full prompt-preparation quiescence. Production must not read `_promptPreflightCount` or patch the installed SDK; other destructive features do not inherit this exception without their own approved scope.

### 1. Scope / Trigger

Apply when an extension permanently rewrites a live session file and then reopens it. The reference `extensions/clear-thinking/index.ts` does not maintain a hardcoded host-version allowlist; instead it gates on runtime UI/switch capabilities, session v3 JSONL validation, file identity/prefix invariants and official idle checks. Re-run the clear-thinking SDK host suites against each installed SDK upgrade to verify persistence/refresh behavior rather than inferring safety from type compatibility alone.

### 2. Signatures

Use public `ctx.waitForIdle()` and recheck `ctx.isIdle()` / `ctx.hasPendingMessages()` at preview and admission; do not add private readiness probes or fixed delays. Use public `ctx.switchSession(path, { withSession: async fresh => { ... } }): Promise<{ cancelled: boolean }>` and `fresh.navigateTree(checkpointId, { summarize: false })`. The extension manager is readonly; use exported `buildSessionContext(entries, anchor)` rather than casting to its mutable owner. `refreshSession(...)` returns `{ success: true } | { success: false; message: string }`.

### 3. Contracts

- Bind the preview to session/path/manager/leaf and an exact UTF-8 file snapshot. Compare in-memory entries against parsed disk entries with JSON serialization semantics (`JSON.stringify` omits `undefined` object properties when `SessionManager` persists live appends, while genuine differences such as `undefined` vs `null` or non-serializable values must still reject). An owned checkpoint append may change bytes, size and timestamps, but must retain `dev`, `ino`, `mode`, `uid` and `gid`; even byte-identical inode replacement invalidates approval. Verify the exact old prefix and sole expected appended entry before the atomic scrub commit.
- Checkpoint data is `{ operationId, anchor, counts }` under `preset.clear-thinking.checkpoint.v1`; it proves only the requested scope. After rename and before the first switch, append-only `pi.appendEntry` persists `preset.clear-thinking.committed.v1` with `{ operationId, checkpointId, counts }`, on the checkpoint's branch. Verify that this append retains the already-cleaned prefix and file identity; never serialize the old manager's still-unscrubbed history.
- A committed renderer proves disk commit, not successful runtime refresh. These custom entries stay out of model messages. The old runtime is usable only before switching; after a second switch, propagate pure outcome data and never access the invalidated outer context.
- Pi opens the replacement manager before shutdown handlers run. Compare the complete already-committed raw prefix and retained file identity at every open and after navigation, then compare all disk/manager entries, not just the active leaf; matching disk/manager copies of a changed header or removed branch do not prove the original session was preserved. Allow at most two opens to absorb a one-shot append; never scrub newly appended thinking or overwrite unknown records. Verify checkpoint ancestry, not exact leaf equality, because null-anchor initialization may append model/thinking entries.

### 4. Validation / Error Matrix

| Boundary | Required outcome |
| --- | --- |
| Accepted Clear Thinking input-preflight gap | Follow the official idle result; document possible interruption of still-preparing input rather than claim a complete concurrency barrier |
| Cancel/no targets/unsupported host or file | No checkpoint, rewrite or model request |
| File identity changes during checkpoint append | Refuse before deletion; report that an attempted checkpoint may remain, including append-then-throw |
| Expected fresh verification failure | Notify inside the last valid fresh callback and return a failure outcome, not a rejection through native resume |
| First or nested switch returns `cancelled` | Return a failure outcome; never throw it through an enclosing `withSession` or assume a second callback ran |
| Disk committed but refresh incomplete | Ordinary command error states disk commit and reopen guidance; no success claim, restoration or extra scrub |
| Real runtime creation fails before fresh context | Native TUI may exit; the committed warning must already be rendered and durable. An outer command catch cannot intercept the host's `process.exit(1)` |

### 5. Good / Base / Bad Cases

- Base: no-op and Cancel-first selection leave inode, bytes and mtime unchanged; Enter/Esc do not delete.
- Good: one shutdown append is preserved by a second open; a veto of that second open returns a full committed-but-incomplete command error without fatal exit.
- Bad: accept new inode because the checkpoint bytes match, rescrub newly appended thinking, or throw expected nested cancellation into the first native resume callback.

### 6. Tests Required

Use the actual `session.prompt` and installed native resume/fatal/custom-entry/notification/error methods, not only a direct command handler or copied UI algorithms. Assert complete error visibility after native resume status, zero fatal stops for expected failures (including second-open veto), retained appended records and no invalidated-context access. Keep a separately labeled native pre-context fatal negative control: exit `1` is expected there, with committed text rendered and the disk record preserved; it is not positive natural-exit evidence. Assert exact retained numeric/string lexemes, permission/owner identity and zero extra provider/fetch calls. Separately label the accepted async-input-preparation case as compatibility evidence, not proof of full quiescence; SDK-reported retry/compaction busy states must still prevent premature confirmation/deletion.

Concrete regression owners: `extensions/clear-thinking/__tests__/{command,sdk-confirmation,sdk-compatibility,sdk-runtime,sdk-tui}.test.ts`, with `sdk-host.mjs`, `sdk-compatibility-host.mjs` and `sdk-tui-host.mjs`. Focused positive suites must exit naturally; repository forced-exit tests prove regressions, not lifecycle release.

### 7. Wrong vs Correct

Wrong: `await ctx.switchSession(file, { withSession: verifyOrThrow })` followed by an outer `ctx.ui.notify` catch. Native resume may terminate first, and the captured context may already be invalid.

Correct: persist the committed-disk notice before switching, settle expected verification/cancellation as structured outcomes inside the refresh owner, then raise an ordinary extension error from outcome data only after the native wrapper returns. Keep real pre-context host-fatal behavior explicit rather than claiming recovery.
