# Testing Guidelines

## Before Development and Delivery

Read [development constraints](../development/index.md), approved task artifacts and complete relevant tests/fixtures. Choose checks by behavior and side effects, not file count. Review final source, staged/unstaged/untracked and relevant committed changes. Rerun affected checks after edits; historical PASS counts do not establish current acceptance.

## Commands and Isolation

Use `node:test` and `node:assert/strict`. Tests live in `extensions/<name>/__tests__/*.test.ts`, `extensions/__tests__/` or `scripts/*.test.mjs`; preserve configured discovery globs.

| Command | Purpose |
| --- | --- |
| `pnpm link-sdk` | Resolve the already installed SDK |
| `pnpm typecheck` | Link SDK and run strict no-emit TypeScript |
| `pnpm test` | Link SDK and run the full configured suite with file concurrency 4 and 30s per-test timeout |
| `pnpm test:low-cpu` | Same SDK and full discovery/exit contract with file concurrency 2 and 30s per-test timeout; trades wall-clock time for lower CPU pressure |
| `pnpm check` | Typecheck and full suite |
| `node --test <focused files>` | Focused regressions without forced exit |

Dependency setup (`pnpm install`) is not a test and requires authorization. Missing tools/SDK mean an environment blocker, not permission to download replacements. Tests are offline and cannot read/write personal config, credentials, memory or sessions. Use temporary agent/config/cwd/log directories and fake package commands; owned local processes must be isolated and cleaned up.

An isolated HOME also changes Corepack/package-manager version and cache selection. Do not invoke a floating Corepack-managed package manager from a cold HOME: it can download a manager and auto-install dependencies before a check/run script. Use an explicitly pinned already-installed entry with setup disabled, or direct installed Node test/TypeScript entry points. A script exit zero does not waive preceding setup failures or downloads; stop package-manager reuse and report unexpected lockfile/node_modules mutations without silently repairing or deleting dependency state.

The project declares no package-manager pin; `pnpm-workspace.yaml` configures `autoInstallPeers: false` and `verifyDepsBeforeRun: false` instead, and both are read by pnpm 10 as well as 12. Corepack itself remains a separate bootstrap boundary: use a selected, already available entry for isolated checks, not a cold shim. Verify actual loaded settings and lock/node_modules stability; do not infer this from script text. `scripts/package-manager.test.mjs` uses `PNPM_TEST_BIN` or the selected `npm_execpath`, never a PATH search/bootstrap; direct Node execution without either explicitly skips native CLI cases. Its cold-HOME fixture checks real configuration, zero local registry requests and no lock/node_modules creation when a check has missing dependencies, and a static guard refuses a reintroduced project manager pin. Run native cases with the existing selected entry for package-manager changes.

Some tests invoke default config loaders: isolate the entire invocation, not only known fixtures. With an existing linked SDK:

```sh
sdk_dir="$(node -e 'const fs=require("node:fs"); const p=require("node:path"); console.log(p.dirname(p.dirname(fs.realpathSync("node_modules/@earendil-works/pi-coding-agent"))));')"
agent_dir="$(mktemp -d)"
PI_SDK_DIR="$sdk_dir" PI_CODING_AGENT_DIR="$agent_dir" pnpm check
result=$?
rm -rf "$agent_dir"
(exit "$result")
```

Guard setup failure before using derived paths. Scope cleanup to self-created directories and retain exit status. Installed SDK resolution is not installation authorization.

## Regression Design

- Exercise actual registered tools, components, parsers and lifecycle methods. Stub expensive external boundaries with typed seams; do not copy production algorithms into fixtures. Assert observables, side-effect order, resulting files and cleanup; handler-source string matching or resolved promises do not prove host behavior.
- Cover malformed/empty input, budgets/Unicode boundaries, repeats, partial setup failure, cancellation before/after awaits, synchronous reentrancy and stale completion as applicable. Demonstrate regression failure with restored defective behavior when practical; never weaken unrelated expectations to fit a fix.
- Keep source transformations test-only, scoped and in-memory. Product must pass the real host loader; Node-only import success is insufficient.
- Distinguish wait release, terminal metadata and actual execution exit. Verify processes, workers, timers, listeners and descriptors are released; `unref()` is insufficient. Test owned cleanup/fencing, not a false claim that cancelling a promise forcibly stops third-party code.
- Preserve first failures; diagnose product versus fixture issues from actual source/output, then rerun scoped repairs. A changed label or fixture exit zero is not proof of success.
- SDK host scaffolds must supply the state read by the actual methods under test: `extensionDialogs`, `extensionOverlays` and the typed service methods actually exercised. A missing registry can fail editor installation/reset and cascade into unrelated-looking assertions; fix the scaffold first, then diagnose remaining product regressions. Do not replace real setter/reset/open/done methods with copied fixture algorithms.
- Live-editor handoff tests must distinguish displayed and expanded collapsed-paste text, shield both redundant writes only during the lease, forward distinct writes, and verify ordinary setters/descriptors resume after success or partial/mount failure. Runtime credential-settlement tests use a controlled promise to prove quit disposal waits after cleanup; do not assert that session replacement waits when the SDK does not.
- Persistence failure tests separate actual SDK atomic rollback (entries/index/tree/leaf/disk unchanged, no appended event) from a fake host that throws after an in-memory append. Preserve append-only history in the latter while excluding unconfirmed content from display/automatic reuse, and prove a later successful persisted refresh. Required missing/undefined wire fields without defaults must reject rather than acquire fabricated empty/zero/null defaults.

## Selecting Checks

Lifecycle/resource changes require focused natural-exit tests, without `--test-force-exit`. The configured full suite uses forced exit; its success cannot establish natural shutdown. Run affected broader suites and `pnpm check` for product changes.

| Changed behavior | Required evidence |
| --- | --- |
| Entry/resource declaration | `scripts/pi-manifest.test.mjs` and affected actual-host loading tests |
| Sync/config/package switching | `scripts/sync.test.mjs`: selection/pruning, unknown-field refusal, profile composition/validation and secret redaction, protected leaves, matching no-write, fresh rereads, removal failure, checkout/ref/path cases and piped-installer rejection |
| Editor/UI/renderers | Actual SDK component/focus/setter tests, narrow/wide text, controls, resize/themes, delegation order and rollback |
| Execution/results/notifications | Actual owner and registered-boundary tests, cancellation/reentrancy/stale session, sink failure and owned cleanup |
| Interactive installer | `scripts/install.test.mjs` and `scripts/install-pty.py`: default multiselect, direct review, review Enter-to-apply, local pnpm prerequisite visibility/order/failure, preview failure/limits/cancellation, pointer alignment/narrow layouts, no-TTY refusal without arguments, non-interactive argument passthrough and exit status, real local and piped shell with fake curl, three-/two-file cleanup, preview-before-write, and exclusive applying-child stdin (including `q` as a prompt answer) |
| Documentation-only | Links/anchors, current command/config claims, active JSONL, language, untracked whitespace and actual spec discovery |

Inspect real filenames/coverage before selecting focused files; this matrix is not a claim that every behavior is covered. A history fixture does not establish installed third-party input-history compatibility. Component tests do not prove terminal appearance, physical IME or arbitrary plugin combinations. Scripted local providers do not establish online model quality.

Reusable authorized CLI/TUI procedures are in [tmux testing](tmux.md). Documentation work does not authorize real terminal/provider execution, installers, personal sync/reload or dependency fetching.

## Focused Plugin Checks

Run selected commands under the same temporary agent-dir/existing SDK isolation above, without forced exit. These are verification entry points, not historical PASS claims:

```sh
node --test extensions/session-assist/session-name/__tests__/*.test.ts extensions/session-assist/recap/__tests__/*.test.ts extensions/session-assist/shared/__tests__/*.test.ts extensions/shared/interaction/__tests__/dialog.test.ts extensions/shared/interaction/__tests__/sdk-dialog.test.ts
node --test extensions/at-path-completion/__tests__/*.test.ts
node --test extensions/beautify/__tests__/*.test.ts extensions/task-ui/__tests__/editor.test.ts
node --test extensions/task-ui/__tests__/*.test.ts extensions/process-tasks/__tests__/*.test.ts
node --test extensions/agent-tasks/__tests__/*.test.ts
```

- Session-assist model modes: default follow and explicit custom for both consumers, preserved existing custom intent, invalid-mode/no-fallback errors, exact per-request model/thinking snapshots, custom without a main model, retained dormant values, authenticated text/supported-thinking menus, atomic linked selection and cancellation, fresh unrelated-field preservation and post-dialog auth/capability revalidation. Preserve actual SDK loading/runtime evidence plus naming quotas/title protection and Recap idle-window/persistence tests; offline providers do not establish online generation quality.
- Session naming: actual SDK projection, conservative input counting, the two-request session quota (no third request, no refund), manual title protection and cancellation; fake providers do not prove title quality.
- Path completion: native negative control, Tab/Enter/unique candidates, asynchronous cancellation, actual host setters/reset, editor/history/undo/paste preservation, later wrappers and safe fallback. Native fd integration uses disposable paths and temporary HOME for `~/`; verify scoped ignored paths, quoting, recursion and result limits without scanning personal home or installing fd. The guarded `tryTriggerAutocomplete(false)` seam in `compat.ts` needs actual-host semantics regression on SDK upgrades, not function-existence proof.
- Beautify: actual loader/resolver/ToolExecutionComponent, image ownership, registered `process_manage`/`agent_manage` v2 metadata across actions/types, exact parameter/result identity matching, unknown/error fallback, partial/final state and wait release without stopping execution, whole-card click toggling for tool and notification cards (padding included, spacer row and images excluded; only left `click` is consumed so `press`/`drag` stay with host selection), terminal-column/background continuity and highlighting budgets/races. Expanded management results use returned content only, without backend I/O or consumption. Editor tests preserve the live receiver/focus/cursor/history/undo/paste and later wrappers through setter/reset failures; independent history fixtures are not the installed input-history package.
- Task UI/processes: `panel.test.ts`, `mixed-waits.test.ts`, `lifecycle.test.ts` and `sdk-runtime.test.ts` cover bounded source snapshots, selection/scroll, shared overlay ownership, viewing without wait release, detach without PID replacement, cleanup ordering and actual SDK lifecycle/reload with typed expensive-boundary seams. Process `activation`, `monitor-*`, `waits` and `lifecycle` tests cover registered commands/WS, sink failures, synchronous shutdown during setup/notifications, quiet reminders/deadlines, TERM→KILL and retained logs. Preserve specific cancellation/late-event tests when selecting smaller suites.
- Tool validation: use registered schemas with the actual `validateToolArguments` boundary. Assert unknown field paths and zero execution effects; cover number and string fractions for `Number({ multipleOf: 1 })`, whitespace-only prompt/message, resume-option conflicts and frontmatter requested/effective values in returned content. For bash, assert nonzero output still includes exit code, spontaneous signals are errors while explicit cancellation is not, and Chinese/emoji output does not falsely claim byte truncation. Workflow tests must compare author-error propagation with tolerated child/thunk nulls and check retained final notification/output reasons.
- Tool usage guidance: registered multiline guidelines must replace inherited guidance and produce one named rule group in the real installed SDK assembler. Preserve unrelated tools and exclude disabled/hidden tools. Test-only file-URL access to the installed assembler is introspection, not a supported product import. Bash coverage includes removed-field refusal before spawn, immediate-background/wait-threshold exclusion, non-interactive explicit-threshold refusal, threshold detach without process termination, natural foreground completion and background notification; keep configured defaults accurate.
- Agent tool guidance: cover the real registered three-tool SDK prompt with alternate legacy settings/templates present but ignored, short descriptions, one usage group each, peer/hidden behavior and feature-gated schema/rules. Validate spawn versus resume fields, real-ID-only messaging, queued/sent non-acknowledgment, configuration precedence including false requests, and mention-clone preservation. Workflow invalid source/meta/JSON input must fail before script persistence or execution registration; preserve journal and script-internal hooks behavior.
- Agent backend: `tool-waits`, `backend-waits`, `runner-cancellation`, `worktree-lifecycle`, `auxiliary-lifecycle`, `loading` and `workflow` tests cover registered interfaces/frontmatter, parent/child guards, bind races, worker natural exit, late noncooperative completion and retained artifacts. Source transformation stays restricted to the test-only in-memory `extensions/agent-tasks/__tests__/source-loader.mjs`; real Pi still loads production through its host loader. Fake Git/RPC/session seams are not actual worktree/provider end-to-end evidence.

- Startup/prefix changes: run `extensions/shared/model-context/__tests__/*.test.ts`, Memory tests, Agent `prompt-context`/`system-inheritance-sdk` and natural-exit runner/reminder regressions under isolated HOME/agent/cwd. Verify approved startup substance and budgets, fixed rules/declarations, no ordinary rescans/broadcasts, explicit-access freshness, branch/reload/fork/compaction and failed-append confirmation. The unshimmed Pi loader must load the real child runner; test source shims alone are not acceptance. Dispose every fixture-owned child, including replaced/completed ones.
- Provider input evidence uses the public OpenAI Responses/Anthropic `onPayload` hooks with both `supportsMidConvoSystemMessages` values and a rejecting custom `fetch`: captured payload plus zero HTTP requests, not online cache hits. Compare actual serialized leading rules/tools and old message prefixes. Use retention:none for exact historical-byte comparison so movable vendor cache-control anchors are not mistaken for preset rewrites, and separately verify cache-enabled leading rules/declarations. Preserve the controlled capture-error assertion and distinguish it from unexpected setup/provider errors. Shared SDK boundary tests may consume actual drafts from a fake-pi Trellis producer; they do not mount native Trellis host/TUI or expand Trellis logic-test permissions.
- Model-input appends (background reminders): drive a real `AgentSession` with an offline scripted provider and assert captured request messages — position relative to tool results/user message, `display:false`, exact request count, and that each request's input is a prefix of the next. Handler-only stubs cannot prove ordering or system-message preservation. Fixture manual compaction needs a small `keepRecentTokens`. See `extensions/runtime-tasks/__tests__/reminder-sdk.test.ts`.
- Trellis: logic tests only, as `.mjs` under `extensions/trellis/__tests__/` (root `test` globs `extensions/**/__tests__/*.test.mjs`). Do not add real Pi host, mounted overlay, TUI rendering or menu-flow tests; drive extension handlers through a fake `pi` object instead. Build the initialized project once and copy it per case (`copyRuntimeFixture` in `runtime-fixture.mjs`, shared `mockPython` router) rather than running a full init per case; rewrite or delete the copied operation record so assertions fail for the intended reason. Python unit tests run through `python-worktree.test.mjs`. Fixtures must not depend on any external checkout or its Git history.

```sh
node --test extensions/trellis/__tests__/*.test.mjs extensions/shared/scroll-panel/__tests__/*.test.ts
python3 -B -m unittest discover -s extensions/trellis/__tests__/python -p 'test_*.py'
```

Full natural-exit integration may use `node --test "extensions/**/__tests__/*.test.ts" "scripts/*.test.mjs"` under isolation; it is separate from the forced-exit package suite. Inspect current tests and limitations before selecting checks, rather than blindly reusing an old matrix. Existing detailed developer notes in extension TESTING files are not user docs or current acceptance; dated results belong in task evidence.

## Runtime Management Migration Checks

Use the runtime-tasks, process-tasks, task-ui, Agent tool-waits/backend-waits/loading and Beautify suites under isolated agent configuration without force-exit. Cover canonical execution handles, stale resume requests versus admitted waits, cross-group refusal, target ownership, child fallback/deny/narrow/depth, and exact result consumption/notification fencing. Loader waits use finite wall-clock budgets, not rapid setImmediate iteration counts that expire before disk I/O under full-suite contention. Run Trellis dispatch fake-pi tests and the configured pnpm check separately.

Test public tool labels and registered renderCall through the shared heading component with narrow/wide Unicode, plain/control text, folded/expanded and no Beautify activation/global theme. Compare public v2 identities across launch/list/results/notifications; historical renderer fallback is not a legacy execution alias. Monitor tests must assert host and direct-call rejection before registry/source effects, positive finite optional times and command/ws XOR, while preserving cadence, silence, termination and session cleanup.

## Shared Widget and Footer Display Checks

Run `node --test extensions/shared/widget-display/__tests__/*.test.ts extensions/__tests__/widget-*.test.ts extensions/__tests__/status-bar.test.ts scripts/pi-manifest.test.mjs` under the isolation rules above. Also run affected Task UI, Recap and Trellis consumer tests. Verify region/group/item order, shared block/inline groups, independent leases, empty groups/separators, ANSI/Unicode wrap/truncate, non-TUI boundaries and existing metric/status semantics. Actual installed SDK Footer factory/setter/reset/dispose and both lifecycle registration orderings must pass; third-party takeover cannot be cleared or reclaimed. The production boundary test enforces the exact owner for both setters under the [shared display contract](../development/widget-display.md). Detailed scenarios belong in test code. Fake UI sinks do not establish real terminal appearance; isolated tmux verification is a separate evidence layer.

## Reporting and Documentation Gates

Record exact commands, relevant inputs/environments, exit codes and unavailable checks. Distinguish PASS, FAIL and NOT_RUN. Driver exception capture followed by exit zero is not success: inspect case errors and output. Verify actual OS cleanup, not merely panel closure/terminal metadata.

Check local relative Markdown links/anchors, affected active JSONL parse/existence, spec language, new-file whitespace and `git diff --check`. Run `python3 .trellis/scripts/get_context.py --mode packages --json` after layer changes and verify substantive indexes, not only directory discovery. Do not rewrite archived evidence to repair current navigation. Empty unused role manifests remain a task-validate diagnostic even when an approved direct start uses allow-empty; dispatched roles need real curated references.

All reusable developer/test methods belong here or tmux.md, including plugin-specific coverage. Dated commands, results and failure/rerun relationships belong in the task implementation record; raw logs use an owned repository-external temporary directory. Only selected minimal long-term evidence belongs in evidence/, and research/ is reserved for authorized research-agent findings. User docs contain functionality/usage/configuration, not testing tutorials or internal contracts. Adding a method does not authorize or prove its execution. Self-review is not independent review; execution completion is not acceptance, commit/push or lifecycle authorization.
