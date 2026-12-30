# OpenAI integration handoff

[Master plan](0.0-master-plan.md) · [Execution rules](RULES.md)

## Current

- **Completed** — 0.0 planning. The runtime still supports Claude only.
- **Next** — [1.0 · Capture Claude behavior](1.0-claude-baseline.md). Start with a synthetic Claude stream and a legacy manifest. Run the baseline suite before moving code.
- **Blockers** — None for offline tests. Claude was unavailable on the planning shell's PATH. A live Claude check still needs a working Claude installation.
- **Decision to carry forward** — Use the Codex app-server with ChatGPT sign-in for OpenAI. Keep Claude as the compatibility default. Validate Windows sandbox behavior and restart safety before enabling the new provider in the UI.

## History

### 0.0 · Planning · 2026-12-30

- **Base** — `86c9711` on `master`. Commit subject `Plan OpenAI integration alongside Claude Code`.
- **Changes** — Added the master plan, execution rules, step files and this handoff. No application or dependency file changes.
- **Plan checks** — Verified all 13 files, 92 relative links, step order, acceptance sections and 10 distinct commit subjects. `git diff --cached --check` passed.
- **Evidence** — `npm.cmd test` passed on Node v26.15.1 including host and preferences smoke tests. The session's original `codex` resolved to an editor-bundled alpha. Installed standalone `@openai/codex@0.180.0` globally under the Windows user npm prefix. Verified `codex.cmd --version`, `codex.cmd login status` (ChatGPT) and `codex.cmd app-server --help` with the ordinary Windows PATH.
- **Protocol check** — Generated a temporary schema with `codex.cmd app-server generate-json-schema --out <temporary-directory>`. The stable binary lists account, model, thread, turn, approval and token-usage methods referenced in these steps. No live model prompt was sent. Presence in the schema alone does not prove runtime behavior.
- **Risks** — Skylla currently assumes synchronous session IDs, reads Claude-specific transcripts, starts Claude usage polling unconditionally and considers resumed plans approved. Steps 1.1 through 2.3 address these assumptions.
- **Next** — Begin 1.0 from the planning commit. Use `git log -1 --oneline -- "notes/plans/openai integration/HANDOFF.md"` to find it.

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
