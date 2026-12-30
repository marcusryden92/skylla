# OpenAI integration handoff

[Master plan](0.0-master-plan.md) · [Execution rules](RULES.md)

## Current

- **Completed** — 3.1 and the Codex-only verification in [3.2 · Verify and document both providers](3.2-release.md). The installer, documentation and release fixes are in `b1a1d3a`.
- **Deferred** — The account-backed Claude and dual-provider checks remain open because a Claude account is unavailable. Resume those checks if an authorized account becomes available.
- **Verification** — Offline, Electron and TUI checks passed with both synthetic providers. Live Codex passed. `npm.cmd test` passed again with 49 offline tests and two smoke tests.

## History

### 0.0 · Planning · 2026-12-30

- **Base** — `86c9711` on `master`. Commit subject `Plan OpenAI integration alongside Claude Code`.
- **Changes** — Added the master plan, execution rules, step files and this handoff. No application or dependency file changes.
- **Plan checks** — Verified all 13 files, 92 relative links, step order, acceptance sections and 10 distinct commit subjects. `git diff --cached --check` passed.
- **Evidence** — `npm.cmd test` passed on Node v26.15.1 including host and preferences smoke tests. The session's original `codex` resolved to an editor-bundled alpha. Installed standalone `@openai/codex@0.180.0` globally under the Windows user npm prefix. Verified `codex.cmd --version`, `codex.cmd login status` (ChatGPT) and `codex.cmd app-server --help` with the ordinary Windows PATH.
- **Protocol check** — Generated a temporary schema with `codex.cmd app-server generate-json-schema --out <temporary-directory>`. The stable binary lists account, model, thread, turn, approval and token-usage methods referenced in these steps. No live model prompt was sent. Presence in the schema alone does not prove runtime behavior.
- **Risks** — Skylla currently assumes synchronous session IDs, reads Claude-specific transcripts, starts Claude usage polling unconditionally and considers resumed plans approved. Steps 1.1 through 2.3 address these assumptions.
- **Next** — Begin 1.0 from the planning commit. Use `git log -1 --oneline -- "notes/plans/openai integration/HANDOFF.md"` to find it.

### 1.0 · Capture Claude behavior · 2026-12-30

- **Base and commit** — `0b1c2fe` → `Test the existing Claude session and run lifecycle`
- **Changes** — Added four offline lifecycle tests to the default suite, a fake Claude CLI and isolated home helpers. Production code unchanged.
- **Decisions** — Use the existing SKYLLA_CLAUDE_CLI override. Direct and hosted turns, split stream framing, reattachment, tool controls and legacy restore all run against synthetic data. The governor advises rather than downgrades automatically, and the per-worker limit warns at turn boundaries.
- **Verification** — `npm.cmd test` passed. Repeated the legacy test four additional times after removing marker echoes from the fake.
- **Risks or blockers** — Legacy resume assumes approval. Reflected handoff markers can trigger duplicate recycling. Guard these paths in 1.2 and 3.0. Live Claude remains untested.
- **Next** — [1.1 · Extract the provider interface](1.1-provider-boundary.md). Start with the transport and session boundary in `src/worker.js`.

### 1.1 · Extract the provider interface · 2026-12-30

- **Base and commit** — `cb0ac25` → `Move Claude behind the Skylla session interface`
- **Changes** — Added the provider registry, Claude session and policy, and reusable child/host transport. Worker owns session readiness, lineage, queued sends and normalized events. App callers use active, pid and hostPid.
- **Decisions** — A session opens with optional native ID and host metadata, then emits ready, line, text, usage, result and exit. Late callbacks are scoped to the originating session. Claude controls and history live behind its adapter.
- **Verification** — `npm.cmd test` passed both smoke tests and eight offline tests including the common contract in `test/providers.test.js`.
- **Risks or blockers** — The orchestrator still uses Claude prompt exports. Model selection, usage polling and dashboard trust are still Claude-specific. Keep selection private until verified.
- **Next** — [1.2 · Persist provider identity](1.2-run-identity.md). Add a versioned manifest reader and writer shared by both launch paths.

### 1.2 · Persist provider identity · 2026-12-30

- **Base and commit** — `979abf4` → `Preserve provider identity across run and session recovery`
- **Changes** — Centralized manifest validation and atomic writes, saved plan state and session opening markers, and scoped history and reporting to the owning provider.
- **Decisions** — Legacy `{"orchestrator":{"sessions":["a"]}}` reads as `{"schemaVersion":1,"provider":"claude","orchestrator":{"provider":"claude","sessions":["a"]},"workers":[],"planApproved":true,"pendingPlan":null}`. New plans persist approval explicitly. Listing never rewrites data.
- **Verification** — `npm.cmd test` passed both smoke tests and 11 tests, including `test/manifest.test.js` for mixed ownership, interruption, history, weekly totals and approval recovery.
- **Risks or blockers** — An interrupted orchestrator startup with no confirmed ID blocks resume. Keep the new Codex adapter private while policies and recovery remain unfinished.
- **Next** — [2.0 · Connect to Codex over stdio](2.0-codex-session.md). Check the stable CLI schema and build the stdio client with an offline test peer.

### 2.0 · Connect to Codex over stdio · 2026-12-30

- **Base and commit** — `4f048f3` → `Add the Codex app-server session adapter`
- **Changes** — Added the private Codex stdio client, command resolver, session and offline peer. The installed CLI 0.180.0 completed initialize, initialized, account/read, model/list and a read-only thread/start in a temporary directory. Nine models included a default. No model prompt was sent.
- **Decisions** — Only a successful turn with an explicit final_answer phase reaches the text event. Missing phases and commentary are display-only. The fake exercises turn/start, turn/interrupt, item events and turn/completed. The descriptor stays outside the production registry.
- **Verification** — `node --test test/codex.test.js` and `npm.cmd test` passed. The full suite includes 22 offline tests plus host and preferences smoke tests. Verified the generated stable protocol schema and removed temporary files.
- **Risks or blockers** — Current policy is read-only with no escalations. No live model turns, writable workspace tests or end-to-end delegation yet. Claude verification uses the synthetic peer.
- **Next** — [2.1 · Enforce permissions and guardrails](2.1-permissions.md). Check sandbox and tool policy enforcement before permitting any writable Codex sessions.

### Context commands · 2026-12-30

- **Base and commit** — `56d4bde` → `Support clear, compact and handoff on orchestrators and workers`
- **Changes** — `/clear` replaces only the targeted conversation and resets orchestrator approval. `/compact` waits for the current turn, then summarizes in place. `/handoff` retains file transfer and optional model switching.
- **Decisions** — [Claude native compaction](https://code.claude.com/docs/en/agent-sdk/skills) accepts focus text. [Codex thread compaction](https://developers.openai.com/codex/app-server/) uses a dedicated request and waits for a contextCompaction item. Both require confirmation before resetting the context meter.
- **Verification** — `npm.cmd test` passed both smoke tests and 24 offline tests including direct and hosted command routing, idle resume and Codex compaction. No live model prompt was sent.
- **Next** — [2.1 · Permissions](2.1-permissions.md). Retain user-requested command coverage in [3.0](3.0-orchestration.md).

### 2.1 · Enforce permissions and guardrails · 2026-12-30

- **Base and commit** — `3e0bec6` → `Route Codex approvals and enforce worker restrictions`
- **Changes** — Added isolated workspace tools, launch policy checks and per-request approvals. Dashboard replies include a card ID. Tests cover two workers with overlapping RPC IDs, changed edit targets, cancellation, workspace boundaries and repeated question labels.
- **Decisions** — [Effective policy](2.1-permissions.md) permits ask or manual at startup. Native shell, delegation and broad permission grants are unavailable. A local fixture showed that feature flags alone still exposed native delegation, so both roles require confirmed isolatedDynamicTools. CLI 0.180.0 requires temporary threads for this policy. Updated recovery and orchestration steps.
- **Verification** — `npm.cmd test` passed 32 offline tests and two smoke tests. `node test/codex-policy-probe.js` passed against the installed CLI with a loopback model fixture. Both modes also opened with ChatGPT sign-in in disposable directories without sending a live model prompt.
- **Risks or blockers** — OpenAI remains private. Temporary threads require Skylla-managed recovery. The workspace tools support bounded text operations, without shell access. Live provider turns and interactive UI testing remain outstanding.
- **Next** — [2.2 · Account for usage and budgets](2.2-usage.md). Normalize cost and usage without sharing Claude rates or treating unknown amounts as zero.

### 2.2 · Account for usage and budgets · 2026-12-30

- **Base and commit** — `d6f915b` → `Separate provider usage and enforce OpenAI budget checks`
- **Changes** — Added cumulative Codex metering, durable usage checkpoints and in-flight markers, budget checks at dispatch, and provider-scoped quota monitoring. Reports, panel labels and weekly totals retain confirmed spend when estimates are incomplete.
- **Decisions** — [Accounting behavior](2.2-usage.md#accounting-behavior) records sources, rate assumptions and cap behavior. Active turns may overshoot together. The startup gate requires unlimited mode for an unpriced model. A cold replacement starts a fresh thread counter and preserves prior spend.
- **Verification** — `npm.cmd test` passed 37 offline tests and two smoke tests. Generated the CLI 0.180.0 schema, checked the signed-in model catalog and parsed one ChatGPT quota window. No live model prompt was sent.
- **Risks or blockers** — Cold recovery, public model selection and live usage validation remain open. Weekly totals use the existing shared user file and are subject to concurrent file updates from separate Skylla processes.
- **Next** — [2.3 · Resume threads and restore history](2.3-recovery.md). Persist display history and bounded recovery context independently of provider thread storage.

### 2.3 · Resume threads and restore history · 2026-12-30

- **Base and commit** — `93a579d` → `Recover Codex threads and display history safely`
- **Changes** — Added local Codex journals, bounded history and cold resume, a run ownership lease and child tracking. The viewer renders Codex history as plain text. Procs shows owned Codex children and checks process identity again before a legacy kill.
- **Decisions** — [Recovery behavior](2.3-recovery.md#recovery-behavior) records the supported path. A cold generation waits for explicit input and carries completed exchanges only. `/clear` resets the history boundary. A PID still in use blocks recovery until the prior child is confirmed gone.
- **Verification** — `node --test test/openai-recovery.test.js` and `npm.cmd test` passed. The full suite includes 43 offline tests and two smoke tests. Verified lease contention, rejected switches during active work, pending approvals, child loss and malformed stdio. Electron shutdown was syntax-checked, with interactive verification deferred to the release matrix.
- **Risks or blockers** — Codex selection remains private until 3.0. No warm Codex recovery. Known spend survives interrupted turns, although incomplete usage pauses new work under a finite cap.
- **Next** — [3.0 · Run the full orchestration loop](3.0-orchestration.md). Add provider selection and resolve a Codex model before creating a run.

### 3.0 · Run the full orchestration loop · 2026-12-30

- **Base and commit** — `04e8497` → `Enable OpenAI orchestration and worker routing from the CLI`
- **Changes** — Registered Codex, added `--provider`, preflight model and policy discovery, provider-aware directives, and bounded handoff transfer. The CLI defaults to Claude and resumes by saved provider.
- **Decisions** — [CLI and controls](3.0-orchestration.md#cli-and-controls) records the supported paths. Codex starts turns in isolated sessions and cannot launch native agents, execute shell commands, or change permission mode in place. Model changes establish a fresh metering generation.
- **Verification** — `node --test test/orchestration.test.js`, `node test/codex-policy-probe.js`, and `npm.cmd test` passed. The full suite includes 48 offline tests and two smoke tests. Both fake providers complete the same worktree scenario. The real CLI probe uses a loopback model fixture.
- **Risks or blockers** — Dashboard controls still require provider-aware options. Live model turns and interactive TUI remain for release verification.
- **Next** — [3.1 · Expose controls in both interfaces](3.1-interfaces.md). Add launcher and folder provider selection backed by sanitized catalogs.

### 3.1 · Expose controls in both interfaces · 2026-12-30

- **Base and commit** — `532ed85` → `Add provider selection and capability-aware controls to Skylla`
- **Changes** — Added provider selection and scoped preferences, tokened model discovery, capability-aware controls, and provider-aware folder launch, resume and tab behavior. The TUI displays the selected provider, plan and approval prompts, and Codex quota.
- **Decisions** — A saved run supplies its provider, model and mode. Launcher preferences apply to new runs. Claude trust prompts run only for Claude. Codex exposes handoff model changes, an immutable live permission mode, and cold recovery.
- **Verification** — `npm.cmd test` passed 49 offline tests and two smoke tests. [Electron smoke](../../../test/provider-ui.cjs) passed with Electron 45.5.0 and synthetic Codex. The HTTP test exercised startup validation, preference storage, new-window arguments and provider-preserving resume.
- **Risks or blockers** — The interactive TUI and live provider release matrix are still open. No account-backed prompt was used in this step.
- **Next** — [3.2 · Verify and document both providers](3.2-release.md). Add installer options and document verified setup, recovery and rollback paths.

### 3.2 · Verify and document both providers · 2026-12-30

- **Base and commit** — `8e1e88a` → `Prepare Skylla release setup for Claude and Codex`
- **Changes** — Added optional provider installation, refreshed the npm lock and generated the Windows shortcut per checkout. Updated setup and recovery docs, added a switch to pause new Codex runs, and fixed direct TUI shutdown and session attachment availability.
- **Decisions** — The stale tracked shortcut was removed from the Git index. The locally generated shortcut targets this checkout. `SKYLLA_DISABLE_OPENAI=1` pauses new Codex runs while preserving stored histories.
- **Verification** — A clean checkout passed `npm.cmd ci` and `npm.cmd test`, and its generated shortcut opened the dashboard. Synthetic Electron and TUI checks passed for both providers. Live Codex completed the plan, worker, report, estimates, manual edit approval, stop and cold resume paths. See the [verification matrix](3.2-release.md#verification-matrix).
- **Risks or blockers** — Native Claude Code 2.1.358 was verified in a disposable signed-out profile. Live Claude and the account-backed dual-provider rows need Claude sign-in. The release step is still open under [the execution rules](RULES.md).
- **Next** — Sign in with an authorized Claude account, run the disposable Claude and dual-provider checks, and commit the final verification matrix.

## Entry template

Append a dated entry above this template after each step. Keep earlier entries intact.

```md
### <step> · <title> · <date>

- **Base and commit** — <starting short hash> → <commit subject or in progress>
- **Changes** — <files, observable behavior and compatibility>
- **Decisions** — <step-specific evidence, rationale and changed assumptions>
- **Verification** — <commands, pass/fail, skipped checks and why>
- **Risks or blockers** — <remaining concerns and recovery options>
- **Next** — <linked step or remaining check and first concrete action>
```
