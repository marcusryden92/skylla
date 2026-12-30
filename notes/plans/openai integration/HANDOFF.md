# OpenAI integration handoff

[Master plan](0.0-master-plan.md) · [Execution rules](RULES.md)

## Current

- **Completed** — 1.1 · Extract the provider interface.
- **Next** — [1.2 · Persist provider identity](1.2-run-identity.md). Add a versioned manifest reader and writer shared by both launch paths.
- **Watch for** — The orchestrator still uses Claude prompt exports. Model selection, usage polling and dashboard trust are still Claude-specific. Keep selection private until verified.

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
