# Skylla

Skylla runs a visible orchestrator and workers with either Claude Code or OpenAI Codex. The orchestrator proposes work, you approve the plan, and each worker gets its own panel. Git worktrees isolate parallel edits. Each run uses one provider.

## Install on Windows

Clone the repository and run `install.cmd`. Choose Claude Code, OpenAI Codex, or both. You can also pass `claude`, `openai`, or `both` as an argument. Setup installs the selected CLI if missing, installs Skylla's dependencies, adds the checkout to your user PATH, and creates `Skylla.lnk`. Use Node 22 or later. Install Git for Windows to use worktrees.

If you move the checkout, rerun setup to update PATH and the shortcut. To recreate only `Skylla.lnk`, run `powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -ShortcutOnly`.

Open the Skylla launcher and choose **Sign in…** to see both providers. Each sign-in button opens that provider's browser flow. You can connect both accounts and choose either provider for a new run. Select **Accounts** in an active dashboard to check or connect either account. The provider CLIs store their own credentials.

You can also sign in from a terminal.

| Provider | Sign in | Check installation |
|---|---|---|
| Claude Code | Run `claude auth login` and follow its sign-in flow | `claude --version` and `claude auth status` |
| OpenAI Codex | Run `codex login` and sign in with ChatGPT | `codex --version` and `codex login status` |

Skylla uses the CLI on PATH. The supported Codex app-server behavior was verified with Codex CLI 0.180.0. If Codex reports an incompatible or managed tool policy, follow the error before launching a run. See the [Claude Code setup guide](https://code.claude.com/docs/en/setup) and [Codex CLI setup](https://developers.openai.com/codex/cli/).

## Start or resume

Run Skylla from your project directory, or pass `-C <dir>`.

```powershell
skylla
skylla "Review this project"
skylla --provider openai --tui "Review this project"
skylla runs
skylla resume <runId>
```

`skylla` and `Skylla.lnk` open the dashboard launcher. Pick a provider there for each new run. A CLI task without `--provider` starts Claude Code. `skylla resume` uses the most recently active run and its saved provider. A conflicting provider override is rejected.

During a run, use the model picker to switch models within the current provider. With both accounts connected, the orchestrator's model picker also offers **Switch provider…** in the local dashboard. Finish or stop active turns first, then choose a destination model and review the handoff text. **Send handoff and switch** sends that text to the selected provider and opens a linked run in the same window. The original run and its workers remain resumable. The linked run inherits the remaining budget and asks before edits and new worker plans.

| Flag | Behavior |
|---|---|
| `--provider claude\|openai` | Select the provider for a new CLI run |
| `--orch-model <model>` | Claude accepts `haiku`, `sonnet`, `opus`, `fable`, or `auto`. Codex accepts an exact model ID or `auto` for the account default |
| `--effort <level>` | Set the orchestrator's initial reasoning effort. The launcher shows levels available for the selected model |
| `--budget <eq>` | Set the run budget in API-equivalent dollars, default 10. Use `unlimited` to remove it explicitly |
| `--mode <mode>` | Use `bypass-edits` (also called `ask`) to accept edits automatically, `manual` to review each edit, or `bypass` for unattended tools including commands. Claude also supports `auto` |
| `--recycle-at <percent>` | Context threshold for an automatic handoff, default 50% |
| `--direct` | Run Claude as a direct child in place of its host. Codex always runs as a direct child |
| `--tui` | Run the terminal interface |
| `--auto-approve` | Approve plans automatically. Without this flag, approve each new or materially changed plan |

Codex model options come from your signed-in account. Open the dashboard's Model control to see available IDs and reasoning levels. A finite Codex budget requires a model with verified rates.

The Codex orchestrator handles planning and review and is instructed to prefer Sol for routine implementation when available. Check the worker names and models at the start of the plan before approving. Skylla checks each Codex spawn against those assignments. To switch an existing worker while keeping its worktree, use a command such as `@ecosystem /model gpt-6.2-sol`. This opens a fresh thread through a handoff and leaves the orchestrator on its current model.

### Codex permissions

**Accept edits** automatically applies permitted workspace edits. **Ask before edits** lets you review each edit. Both modes restrict tools to workspace operations, questions and handoffs. Neither can launch Python, Blender or Git.

**Bypass** enables commands and automatic edits for the orchestrator and every worker. Choose **OpenAI · Codex → Mode → Bypass** in the local launcher, then start a run or click a saved Codex run and confirm. From the project directory you can also use `skylla --provider openai --mode bypass "Run the tests"` or `skylla --mode bypass resume <runId>`. Close the previous instance before resuming. Bypass requires a fresh opt-in on each launch. A saved Bypass run reopens in Accept edits by default.

**Only use Bypass with trusted projects.** Commands start in the assigned directory with your account's file and network access. They can operate outside the worktree and do not have Claude's Git guards. The Shell tile shows command previews. Each command has a five-minute timeout and a 32 KiB output limit per stream. Use `/stop` to interrupt a turn. In Bypass, dashboard input requires the local window. Worker plan approval remains separate and can be automated with `--auto-approve`.

## Controls

Type a message to the orchestrator, or prefix it with `@name` or `@<session-id-prefix>` to target a worker.

| Command | Behavior |
|---|---|
| `/approve`, `/reject [reason]` | Respond to the orchestrator's plan |
| `/allow`, `/deny`, `/answer <text>` | Respond to an edit approval or question |
| `/clear` | Start an empty session and retain known spend. Clearing the orchestrator resets plan approval |
| `/compact [focus]` | Summarize in the same session when the current turn finishes. Claude accepts optional focus instructions |
| `/handoff [model]` | Save a summary and continue in a fresh session. Also available as `/recycle` or `/pipe` |
| `/model <model>` | Change model while keeping a Claude conversation, or switch Codex through a fresh handoff |
| `/effort <level>` | Reopen the current Claude conversation at that effort, or apply it to the next Codex turn |
| `/stop` or `/esc` | Interrupt the current turn |
| `/kill` | Retire a worker and retain its usage in the run totals |
| `/status` | Show the selected session's model, generation, context, usage and ID |

The dashboard adds resizeable and maximizable tiles, a transcript viewer, Git diff review with Merge and Discard, a process list and notifications. The TUI shares task routing, plan approval, questions, budgets and recovery. Use the dashboard for the visual Git and transcript views.

| Capability | Claude Code | OpenAI Codex |
|---|---|---|
| Permissions | Claude controls, with worker Git guards. Mode can change during a run | Choose Ask before edits, Accept edits or Bypass at launch. Native delegation is disabled |
| Attachments and shell tile | Available in the dashboard | Shell tile in Bypass only. Place text files in the assigned workspace for Codex to read |
| Models | Aliases and automatic escalation ladder | Discovered IDs, manual model choice, and handoff for model changes |
| Restart | Hosted sessions can reattach, including via dashboard Restart | Close the run and resume it. Skylla opens fresh isolated threads and restores bounded local context |
| Unrecognized slash commands | Passed to Claude Code | Handled locally as unsupported |

## Budgets and usage

Skylla gates new workers on plan approval and caps the concurrent worker count at 18. The per-worker budget is half the run budget. Claude's cap gates new spawns and warns at worker turn boundaries. The Claude Max governor advises on model choice and leaves the decision to you and the orchestrator.

Codex checks the run cap and worker cap before every new turn, including compaction and automatic prompts. Work already in flight can overshoot an estimate. Missing telemetry preserves known partial spend and pauses new turns under a finite cap. Use `/budget unlimited` if you explicitly want to continue with incomplete metering.

The run, weekly tally and report show API-equivalent dollars. Codex amounts are estimates from token counts and dated Standard API rates. ChatGPT quota windows track subscription usage independently. Hover over the ChatGPT percentage to see when Skylla last updated it and when each quota resets, if available. See the [metering assumptions](notes/plans/openai%20integration/2.2-usage.md#accounting-behavior).

`@@DONE` writes `report.md` in the run directory. Change the cap with `/budget 30`, `/budget +10`, or `/budget unlimited`.

## Recovery and troubleshooting

- **CLI unavailable**. Open a new terminal after installing the CLI and check its version. The launcher reports which provider needs setup. For an explicit local override, point `SKYLLA_CODEX_CLI` or `SKYLLA_CLAUDE_CLI` at the installed CLI executable.
- **Codex model unavailable**. Refresh the launcher catalog with the desired provider selected, then choose a model available to that ChatGPT account.
- **Codex run still owned**. Close the other window or wait for its child processes to exit. If a prior PID is still present, inspect it before attempting recovery.
- **Interrupted Codex turn**. On resume, the first new message receives the saved completed exchanges. Workers reopen idle. Review any partial workspace changes before asking them to continue. Clearing a session starts a new history boundary.
- **Remote dashboard**. `skylla "task" --host 0.0.0.0` binds to the network. The dashboard URL contains an auth token. Use a trusted network or protected tunnel.

Run data lives under `<project>/.skylla/runs/`. It includes manifests, reports, handoffs, and local Codex recovery journals. Keep this directory private. Layouts live in `<project>/.skylla/layout.json` and weekly estimates in `~/.skylla-usage.json`.

## Rollback

Set `SKYLLA_DISABLE_OPENAI=1` before starting Skylla to pause new Codex runs while keeping existing data readable. To downgrade, close the current instances and back up your project's entire `.skylla` directory and any worktree changes. Use a separate checkout with a separate run directory for an older build. Older versions can reject or misread manifests that contain a provider field. Reopen Codex histories with a build that supports the saved provider.

## Contributing

Register a provider in `src/providers/index.js` with its session factory, model and mode capabilities, and history reader. Keep native transport and account data inside the adapter. Emit common session events for the shared orchestration engine. Use `test/providers.test.js` as the contract example and add a deterministic fake for the adapter's protocol. Run `npm.cmd test` on Windows. The [release verification notes](notes/plans/openai%20integration/3.2-release.md) record live and interactive checks separately.
