# Execution rules

[Master plan](0.0-master-plan.md) · [Handoff log](HANDOFF.md)

## Start a step

1. Read the master plan, the current handoff and the linked step. Check `git status --short --branch` and `git log -3 --oneline`. Preserve unrelated changes. Verify that the previous step's commit is present before building on it.
2. Read the actual files named by the step. Paths describe the starting repository and may change during extraction. Follow equivalent code if it moves.
3. Work on one numbered step at a time. Record any decision that changes a later step in both its file and the handoff. Do not fold unrelated refactors into the commit.

## Invariants

- Keep Skylla in charge of visible delegation, worktree selection, plan approval, budgets and worker limits. Native provider features must never silently route around them.
- Keep protocol parsing and authentication provider-specific. Share capabilities and normalized events. Resolve the selected provider lazily so a missing second CLI cannot break startup.
- Treat session IDs as opaque and provider-owned. Preserve existing manifests, direct mode, Claude hosts and CLI defaults. Reject unknown providers explicitly.
- Use the provider's login mechanism. Keep credentials, raw account responses, private transcripts and live run data out of fixtures, logs, snapshots, host configuration and commits. Use synthetic data for tests.
- A capability needs a verified implementation before it can be advertised. Show the effective permission policy. Refuse unsupported operations with an actionable explanation.
- Default tests run offline against fakes with temporary homes and run directories. Keep paid or account-backed tests explicit and separate. Never change a real project's trust settings or run destructive Git commands to test a denial.

## Finish a step

1. Run its checks and `npm.cmd test` on Windows (`npm test` elsewhere). Wire new deterministic regression suites into the default command. Record the commands and outcomes, including skips and their impact.
2. If a required check fails, keep the step open. Update the handoff with the failing case, what changed and the next diagnostic. Resume that step before starting dependent work.
3. Mark the finished row **Done** and the next row **Ready** in [0.0](0.0-master-plan.md). Replace the current section of [HANDOFF.md](HANDOFF.md) and append an entry using its template. Include the step-specific evidence and proposed commit subject.
4. Stage the step's implementation, tests, updated plan and handoff together using explicit paths. Review `git diff --cached --stat` and `git diff --cached`, then run `git diff --cached --check`. Exclude secrets, generated schemas and unrelated files.
5. Commit locally with the subject from the step. Verify with `git log -1 --oneline` and `git status --short`. Resolve the new hash from Git when resuming. Record it as the **base** in the next entry to avoid a self-referencing commit hash.
6. Continue only after the commit exists. Leave one coherent commit per completed step, including the handoff. Keep partial work clearly marked if interrupted. Push or publish only when requested.
