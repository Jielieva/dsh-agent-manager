# Agent Manager for DeepSeek Harness

An out-of-tree DSH bundle that adds an **Agent manager** page to the left sidebar. It turns coding requests into separate, concurrent DSH sessions (one session per task), can run each task as a **team of specialized agents** (a lead plus worker agents with their own roles and models) or as a **deep-dive adversarial loop** (Solver → Critic → Verifier with structured handoffs and circuit breakers), or as a **Swarm (Beehive) run** (Coordinator plan with zero-overlap file scopes, parallel named Workers, persisted shared message board, and one global Verifier), connects any number of OpenAI-compatible API profiles, watches activity, runs a verification command after each completed turn, feeds failures back to the agent for up to three repair rounds, asks for approval before dangerous operations, snapshots edits for **Accept all / Undo all**, and gives each managed task five extra tools.

No DSH source is modified: the Host half is an ordinary profile bundle plugin, the Client half is a Web page registered through DSH slots, and the page talks to the Host through the authenticated Connection RPC channel (with a loopback Web-route fallback).

## Where to find it

Open the left sidebar and select **Agent manager** (中文界面：**智能体管理器**).

## Usage

1. Click **New task**.
2. Fill in:
   - **Task mode** – **Standard task** (lead + worker team, described below), **Deep dive (Solver → Critic → Verifier)** (adversarial deep-dive loop), or **Swarm** (parallel named Workers with disjoint file scopes and a shared message board).
   - **Goal** – what the agent should do (in deep-dive mode this is the **Problem**).
   - **Working directory** – an existing absolute directory used as the task's cwd.
   - **Verification command** (optional) – e.g. `npm test`, `node verify.cjs`. In deep-dive mode this is the Host's objective verification gate.
   - **Agent team** – in standard mode the lead is always present; add worker agents, give each a role preset or custom instructions, and pick the DSH default or any configured API profile for each agent. A task can have up to 8 agents.
   - **Run verification automatically after each completed turn** – on by default in standard mode (deep-dive mode orchestrates its own Critic/Verifier loop).
3. The task opens as its own DSH session (the lead agent). Additional worker agents run as DSH subagents of that lead. The page lists its task plan (from `todo_write`), streamed activity (user/assistant/tool/approval/turn entries), pending approvals, verification state, and snapshotted file changes. The page lists its task plan (from `todo_write`), streamed activity (user/assistant/tool/approval/turn entries), pending approvals, verification state, and snapshotted file changes.
4. When a turn ends with `completed` and automatic verification is enabled, the Host runs the verification command in the task directory:
   - exit code `0` → verification passed, task completed;
   - non-zero → the errors are sent back into the same session as an auto-verify user message and the agent repairs; this repeats up to **N failed retries** (3 by default), then the task becomes `failed` and verification is `exhausted`;
   - a new real user message resets the retry counter.
5. **Verify now** runs verification immediately; **Save** updates the command and auto-verify flag for the selected task. With automatic verification off, **Verify now** only reports the result (a failure marks the task failed but does not inject a repair prompt), and completed turns are not auto-verified.
6. Dangerous operations inside a managed task pause on the DSH approval flow. Answer the approval prompt in the task's conversation (use **Open conversation**). The Agent Manager page shows the pending approvals.
7. **Changed files** lists snapshots captured before `write`, `edit`, `apply_patch`, `write_file`, and `apply_diff`:
   - **Undo all** restores every snapshotted file to its pre-task state (or deletes files that did not exist);
   - **Accept all** keeps the changes and clears the snapshots.
8. **Cancel task** cancels the running turn and aborts any in-flight verification. **Remove from list** deletes a finished task's metadata and snapshots; its DSH session is kept.

## API profiles

Click **API profiles** in the page header to manage any number of OpenAI-compatible Chat Completions endpoints. Each profile is saved separately with:

- **Name** – a label such as `DeepSeek`, `OpenAI`, or `Local`.
- **Base URL** – e.g. `https://api.deepseek.com`, `https://api.openai.com/v1`, or a local gateway; `/chat/completions` is appended when absent.
- **API key** – optional for local endpoints. Leave the field blank when editing to keep the saved key. A stored key lives in `state.json`; set the `AGENT_MANAGER_API_KEY` environment variable to avoid writing it to the file.
- **Model** – e.g. `deepseek-chat` or `gpt-4o-mini`.
- **Context window** / **Max output tokens** – capacities advertised to DSH for that model.

**Test connection** calls `GET <base>/models` with the draft endpoint and key, reports the model ids the endpoint returns, and fills the model suggestions list. **Save profile** validates the name fallback, base URL, and model. A profile that is referenced by a saved task cannot be deleted until those tasks are removed.

Each profile is exposed to DSH as its own model route (`agent-manager-api-<profile id>`), with its own model metadata and API key. The adapter sends the current request messages and complete DSH tool declarations, and supports SSE streaming as well as non-streaming JSON responses. API key material is never returned by the snapshot or settings RPC; only a masked hint and the key source (`stored`, `env`, or `none`) are exposed.

## Agent teams

A task can use multiple agents that collaborate like a small team:

- The first agent is the **Lead**. It runs in the task's root DSH session, plans the work, coordinates the team, and integrates results into the final answer.
- Each additional agent is a **Worker**. Workers are started as independent DSH subagents (`spawn` provider) under the lead, with their own prompt and their own model.
- Every agent has a **role preset** (Team lead, Researcher, Engineer, Reviewer, Tester, Architect, Technical writer) or custom role instructions. Pick the model that suits each role: the DSH default or any configured API profile, so different agents can use different APIs.
- The Host enables DSH's native **Agent Teams** mode for the lead's tree and creates one shared team task per worker. Workers can claim and complete their team task; the lead can track the board with the team task tools.
- Worker completion notices are delivered back to the lead automatically by DSH's subagent runtime. The lead can also use the native subagent control tools to message or wait for workers.
- Automatic verification waits until no worker agent is still starting or running and the lead has settled, so a worker's completion notice is not mistaken for the end of the task.
- The Agent team section in the task detail lists each agent's role, model, status, team task, latest result, and an **Open conversation** action for its session.
- The five managed-task tools, snapshots, and approval guards also apply to worker sessions. Cancelling a task stops its workers as well as the lead.
- `agent_manager` tool: `create` accepts an `agents` array (`[{ role, api_profile_id }]`, first entry is the lead), and the `list_apis` action returns public API profile metadata without keys.

When the DSH Agent Teams service is unavailable, workers still run with their role prompts and return results to the lead; the shared team task board is simply skipped.

## Deep dive mode (Solver → Critic → Verifier)

Select **Deep dive (Solver → Critic → Verifier)** in **New task** to run a deterministic adversarial loop that avoids single-agent confirmation bias:

1. **Solver** (the task's root DSH session) investigates the **Problem** using the optional **Reproduction clues**, proposes a root-cause **hypothesis**, and implements the minimal fix. When its turn ends, the Coordinator captures its final answer (not its hidden reasoning) and the patch diff computed from the Host's file snapshots.
2. **Critic** runs as a **fresh, isolated DSH subagent** with a clean context. It receives only the Problem, reproduction clues, Solver's final answer, and the patch diff. It must return structured findings: `findings: [{ severity: "high"|"medium"|"low", counter_example }]`, `residual_risks`, and `summary`. Vague praise is not accepted.
3. **Verifier** runs as a **second fresh subagent** after the Critic. It receives the same handoff plus the Critic's structured findings (claims, not facts), runs the reproduction command/tests/checks it needs, and must return `{ verifier_status: "PASS"|"FAIL", evidence_log }`.
4. If the Verifier returns PASS and a verification command is configured, the Host runs that command too and appends its exit code/output to `evidence_log`; a failure turns the round's `verifier_status` into FAIL.
5. **Success condition:** the Critic reports **no `high` severity finding** AND `verifier_status` is **PASS** (and the Host verification command, if any, exits 0). Medium/low findings are preserved as residual risks in the final report.
6. **Circuit breakers:** the loop stops when `max_rounds` (default 3, configurable 1–10 per task) is reached, or when **two consecutive rounds** have `verifier_status = FAIL` with highly repetitive evidence logs (digit/hex/whitespace normalized, Jaccard similarity ≥ 0.8). On a breaker the task ends as `failed` / stage `circuit-broken` and the report still includes the best round's solution plus an **unresolved residual risk report**. Otherwise the Coordinator injects the Critic findings and Verifier evidence into the Solver session and starts the next round.

Each round is stored with the structured handoff fields:

```json
{
  "round": 2,
  "hypothesis": "…",
  "patch_diff": "### answer.txt (modified)\n-0\n+42",
  "critic_findings": [{ "severity": "high", "counter_example": "…" }],
  "verifier_status": "PASS",
  "evidence_log": "…"
}
```

The task detail shows the current stage badge (Solving / Critic attacking / Verifying / Repairing / Verification passed / Circuit broken / Failed), round progress, the three role cards with models and session links, collapsible per-round cards (hypothesis, patch diff, findings by severity, residual risks, Verifier evidence, Host verification output, per-round token usage), and the final report (final solution, change summary, verified boundaries, unresolved residual risks, total tokens per role). Token statistics rely on provider usage reporting; the adapter requests `stream_options: { include_usage: true }`.

The standard **Verification** section stays visible for deep-dive tasks as well: **Save** updates the verification command (used from the next round onward); **Verify now** runs the objective command once and reports the result without injecting a repair round; the auto-verify toggle is managed by the deep-dive loop and is shown disabled. Manual verification is rejected while a Critic/Verifier evaluation is in flight.

`agent_manager` tool: `create` supports `mode: "deep-dive"`, `repro`, `max_rounds`, and `agents` (up to 3 entries in order `[Solver, Critic, Verifier]`, each with optional role and `api_profile_id`). With no agents and `use_api: true`, all three roles use the first configured API profile.

## Swarm mode (Beehive)

Select **Swarm** in **New task** (or `agent_manager` `create` with `mode: "swarm"`). A swarm run works like this:

1. **Coordinator** (the task's root DSH session) scans the workspace and returns a strict JSON plan: `{ summary, workers: [{ name, goal, file_scope }], verification_focus }`. The Host validates that worker names are unique, every scope is an explicit workspace-relative file path (no globs/directories/absolute paths/`..`), and **file scopes never overlap**. Invalid plans are sent back to the Coordinator up to `swarmMaxPlanAttempts` attempts.
2. **Dispatching**: the Host creates per-file write locks and, when `use_worktree` is enabled, a Git worktree per Worker under `.swarm/worktrees/<worker-name>`. Worktree mode requires a Git repository and the `git` executable; files are merged back into the main workspace in plan order and a conflict stops the merge with `CONFLICT` recorded.
3. **Named Workers** run as fresh DSH subagents through a bounded pool (`Promise.allSettled`, `max_concurrency` default 3, per-task 1–10). Each has its own context and the Worker default model. Workers can only read/modify files in their whitelist: `tools/pre-execute` resolves every target to its **real path** (symlink-safe), rejects out-of-scope reads/writes, denies shell (`run_command`/`pwsh`/`bash`), broad search (`grep`/`glob`/`search_codebase`), subagent and `agent_manager` tools, and takes a per-file **write lock** that is released after each write (via `tools/post-execute`) or when the worker ends.
4. **Shared message board**: Workers use `swarm_board_post` / `swarm_board_read` / `swarm_board_wait`; the Host also auto-pulls unread messages addressed to a Worker or `@all` before its next non-board tool call (the tool call is rejected once with the message JSON, forcing the Worker to consume it). Messages use the strict schema `{ id, ts, from, to, topic, summary, affected_symbols, ref_files, requires_ack }`, where `topic` is one of `interface_change | dependency_ready | blocker | question | done | failed`. Each Worker has a `last_read_id` cursor; reading a `requires_ack` message records its acknowledgement. `swarm_board_wait` sets the Worker to `waiting` and suspends until a `dependency_ready` message arrives, the target track terminates, or the timeout (default 120 s) fires; timeouts/termination record a blocker on the track. The board is persisted to `.swarm/sessions/<taskId>/board.jsonl` and mirrored to `.swarm/board.jsonl`.
5. **Global Verifier**: after every Worker reaches a terminal state, one fresh Verifier subagent receives all Worker tracks, the full board, Host-detected unresolved blockers/unacked messages, the captured diff, and any worktree conflict. It runs the configured verification command/tests with structured output `{ verifier_status, evidence_log, unresolved_issues, summary }`. The Host also enforces deterministic gates: all tracks `done` with no blockers, no unresolved `blocker`, every `requires_ack` message acknowledged, no worktree conflict, and the objective `verifyCommand` exit code 0. Final outcomes are `passed`, `failed`, `partial_success` (some tracks done, some failed) or `cancelled`; a report is written to `.swarm/sessions/<taskId>/report.md` with the overall conclusion, Worker track table, board highlights, Verifier evidence, unresolved risks, duration, and token usage (Coordinator/Workers/Verifier/total).
6. **Retry**: for a finished `failed`/`partial_success` swarm, **Retry failed tracks** (RPC `retrySwarmFailed`, `agent_manager` `retry_failed`) resets only failed/timed-out/cancelled Workers to queued and re-runs them plus the global Verifier; completed tracks are preserved.
7. **Cancellation**: cancelling aborts the global run signal, disposes active subagents, releases all file locks/leases, and records `cancelled` on the swarm, Workers, and Verifier while preserving persisted state.

Configuration: `swarmMaxConcurrency` (3), `swarmMaxWorkers` (12), `swarmMaxPlanAttempts` (2), `swarmWorkerTimeoutMs` (300000), `swarmVerifierTimeoutMs` (300000), `swarmWaitTimeoutMs` (120000). API requests have a 60 s connect/header timeout (`apiRequestTimeoutMs`) and retry network errors, HTTP 429, and HTTP 5xx up to 3 times with exponential backoff plus jitter (`apiMaxRetries`, `apiRetryBaseDelayMs`).

`agent_manager` tool: `create` supports `mode: "swarm"`, `max_concurrency`, `use_worktree`, and `agents` (up to 3 entries in order `[Coordinator, Worker default model, Verifier]`); named Workers inherit the Worker default. The task detail shows a two-column Swarm board (Worker tracks on the left, filterable board on the right), Worker scope/status/duration/tokens/files, Coordinator/Verifier cards, a final report with board highlights and Verifier evidence, plus **Retry failed tracks**, **View summary diff**, and the standard verification/changes/log sections. The verification section remains visible; auto verify is managed by the swarm loop and the "Verify now" button only reports the objective command once without injecting a repair round.

## Managed-task tools

Only sessions created by Agent Manager see these task tools (they are hidden from ordinary sessions). Swarm tasks additionally expose the three shared-board tools (`swarm_board_post`, `swarm_board_read`, `swarm_board_wait`). The managed file/shell tools are:

| Tool | Purpose |
| --- | --- |
| `read_file` | Read a UTF-8 text file relative to the task cwd; large files truncate. |
| `write_file` | Create/overwrite a UTF-8 text file; parent directories are created. |
| `apply_diff` | Replace an exact literal snippet; single match by default, optional `replace_all`. |
| `run_command` | Run a shell command in the task cwd and return `stdout`, `stderr`, `exitCode`, `timedOut`. |
| `search_codebase` | Literal, case-sensitive text search under the task cwd, skipping common dependency/build directories. |

DSH's native tools remain available too (`read`, `write`, `edit`, `apply_patch`, `pwsh`/`bash`, `grep`, `glob`). The DSH `todo_write` tool drives the Agent Manager task list, and MCP servers connected to the profile still contribute their tools normally.

A separate `agent_manager` tool is visible to every session and calls the same Host operations as the page: actions `list`, `list_apis`, `create` (goal, cwd, verify_command?, auto_verify?, mode?, repro?, max_rounds?, max_concurrency?, use_worktree?, agents?, use_api?), `cancel`, `verify`, `set_verify`, `retry_failed`, `accept_changes`, `undo_changes`, and `remove`. Approval decisions remain user-only and are answered in the conversation.

## Safety

A `tools/pre-execute` hook runs for managed-task sessions only:

- Shell commands matching destructive patterns (`rm -r`, `Remove-Item -Recurse/-Force`, `del /s`, `git push`, `git reset --hard`, disk format/partition, shutdown/reboot, registry delete, remote script piping) return `ask`, pausing the call on DSH's approval flow.
- File mutations whose resolved path is outside the task working directory return `ask`.
- Writes to protected targets (`.env*`, `.npmrc`, `.pypirc`, key files, credential/secret-named files, `.git`, `.ssh`, `.aws`, `.kube`, `.gnupg`, `.terraform`, `.github/workflows`) return `ask`.
- In a session whose approval policy is `never` (approval prompts disabled), DSH rejects those asks automatically.

## Configuration

The inserted row in `cordis.patch.yml` can be edited:

| Key | Default | Meaning |
| --- | --- | --- |
| `maxTasks` | `50` | Maximum tasks returned to the page. |
| `maxVerifyAttempts` | `3` | Failed verification retries per user request. |
| `verifyTimeoutMs` | `120000` | Verification command timeout. |
| `autoVerify` | `true` | Enables turn-end verification globally (tasks also have their own flag). |
| `guardDangerousCommands` | `true` | Ask before dangerous shell commands. |
| `guardOutsideWorkspaceWrites` | `true` | Ask before writes outside the task cwd and protected-file edits. |
| `snapshotMaxFileBytes` | `262144` | Per-file snapshot size limit (UTF-8 bytes). |
| `snapshotMaxTotalBytes` | `4194304` | Per-task snapshot total limit. |
| `maxLogEntries` | `60` | Activity entries kept per task view. |
| `deepDiveMaxRounds` | `3` | Default max Solver/Critic/Verifier rounds for deep-dive tasks (per-task `maxRounds` overrides). |
| `deepDiveRoleTimeoutMs` | `300000` | Timeout for one Critic or Verifier subagent run. |
| `deepDiveRoleRetries` | `1` | Retries for a role that fails to return valid structured output or hits an infrastructure error. |
| `apiRequestTimeoutMs` | `60000` | API connect/response-header timeout; long streaming generations are not cut off. |
| `apiMaxRetries` | `3` | Retries for network errors, HTTP 429, and HTTP 5xx, with exponential backoff + jitter. |
| `apiRetryBaseDelayMs` | `500` | Base delay for API retries. |
| `swarmMaxConcurrency` | `3` | Default maximum parallel Workers for a swarm task. |
| `swarmMaxWorkers` | `12` | Maximum named Workers accepted by the Coordinator plan. |
| `swarmMaxPlanAttempts` | `2` | Coordinator plan attempts allowed before a swarm task fails. |
| `swarmWorkerTimeoutMs` | `300000` | Total execution timeout per Worker. |
| `swarmVerifierTimeoutMs` | `300000` | Global Verifier timeout. |
| `swarmWaitTimeoutMs` | `120000` | Default dependency wait timeout for `swarm_board_wait`. |

## Data

Task records and snapshots live in:

```text
$DSH_HOME/plugins-data/dsh-agent-manager/state.json
```

The file stores task metadata (goal, reproduction clues, mode, cwd, verification settings and last result, status, agent team members with their roles, models, worker session ids and team task ids), pre-edit file snapshots, API profiles (names, base URLs, models, capacities, and API keys when saved rather than supplied through `AGENT_MANAGER_API_KEY`), for deep-dive tasks the structured round handoff, circuit-breaker state, final report, and token usage totals, and for swarm tasks the plan, Worker tracks/scopes/cursors, board messages and acknowledgements, locks/conflicts, Verifier result, report, and usage. Swarm sessions additionally persist under the task working directory at `.swarm/sessions/<taskId>/` (`state.json`, `board.jsonl`, `report.md`) with `.swarm/board.jsonl` mirrored for the active task; worktree mode creates `.swarm/worktrees/<worker-name>` (kept on conflict/failure for inspection, removed after a successful run). Deleting the file or the plugin row does not delete any DSH sessions; it only clears Agent Manager bookkeeping, snapshots, and API profiles.

## Limitations

- Approval prompts are answered in the DSH conversation UI; the Agent Manager page surfaces pending approvals and offers **Open conversation** but does not replace DSH's approval answerer.
- Per-file snapshots cover file-tool edits only. Files changed indirectly by a shell command (`run_command`, `pwsh`, `bash`) are not snapshotted for Undo.
- Binary files and files above the snapshot limits are skipped with a Host warning; oversized/binary changes appear without a text diff.
- Each task gets its own DSH session and cwd, which isolates conversation context and working directory. Standard and deep-dive modes do not create Git worktrees automatically; Swarm mode can opt into per-Worker worktrees (`use_worktree`).
- The page polls the Host every ~2.4 seconds for updates; it does not open a dedicated WebSocket.
- The API adapter speaks OpenAI-compatible `POST /chat/completions` (streaming SSE or one JSON response) and `GET /models` for connection tests. It is text-only, sends no custom provider headers, and relies on the endpoint supporting standard tool calling when DSH tools are needed. Some providers do not implement `/models`; in that case save the endpoint and model manually.
- Workers are started as fresh DSH subagents and do not inherit the lead's conversation. Each worker receives the task goal, its role instructions, and (when available) its shared team task id.
- Worker approval prompts appear in the worker's own session; the task detail marks that agent as waiting for approval and offers **Open conversation**. The root approvals list shows only the lead's pending approvals.
- The page is a task overview; full conversation history, approval cards, and model controls remain in DSH's normal session view.
- The leader can start additional subagents through native DSH tools, but automatic verification busy-tracking and the Agent team section cover only the agents configured in the task.
- In deep-dive mode, Critic and Verifier are fresh one-shot subagents each round; they do not keep memory across rounds. The handoff is the structured round record (hypothesis, patch diff, findings, evidence), not the Solver conversation. The Solver is instructed not to start extra subagents.
- Token totals depend on the provider reporting usage in streamed responses; providers that omit usage show 0 tokens even though the round ran.
- The objective verification command runs in the task working directory with the Host's shell service, exactly like standard verification, and is not itself sandbox-approved per call.
- Swarm Workers cannot run shell commands, broad searches, subagents, or `agent_manager`; they read/write only their whitelisted files using the file tools and coordinate through the board. The global Verifier runs tests/commands. This protects scope isolation but means a Worker cannot run its own build/test loop.
- Swarm auto-pull is a forcing function implemented in `tools/pre-execute`: when a Worker has unread messages, its next non-board tool call is rejected with the message JSON and marked read, then the Worker retries. It is not a silent in-place context edit mid-turn.
- Swarm Worker file locks are in-memory per task and per write (released on post-execute or Worker end); they do not coordinate across separate DSH processes or multiple Agent Manager plugin instances.
- Git worktree mode requires a Git repository **and** the `git` executable on PATH. In this project's local test environment `git` was not on PATH, so worktree mode was implemented but not exercised end-to-end here; file-lock scope isolation was exercised end-to-end. Worktree merge copies scoped files back in plan order and flags `CONFLICT` when a main-workspace scope file changed since the pre-run baseline; it is not a Git branch merge/cherry-pick.
- Swarm persistence (`.swarm/sessions/<taskId>/state.json`, `board.jsonl`, `report.md`) supports post-mortem inspection; automatic resume of an interrupted swarm after a plugin crash is not implemented.
- The API per-request timeout covers the connect/headers phase (so long streaming answers are not cut off), and retry/backoff applies to Agent Manager API profiles through this adapter, not to the DSH default model provider.
- Role prompts (Coordinator/Worker/Verifier) are delivered as the first task prompt of a fresh subagent with its own clean context and DSH's default system prompt; they are not separately registered agent presets. Strict JSON output is enforced with `structured_output` for Workers and the Verifier; the Coordinator's plan is validated and replanned by the Host.

## Development

```powershell
# Syntax checks
node --check index.js
node --check client.js
Get-ChildItem lib -Filter *.js | ForEach-Object { node --check $_.FullName }

# Unit tests (Node 24 built-in runner)
node --test test/*.test.mjs
```

Install in a DSH profile with **Plugins → Add plugin** pointing at this directory, or with the `plugin_manager` tool's `install_bundle` action and this directory's absolute path as the target.
