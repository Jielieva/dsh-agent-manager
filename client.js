/* Browser half of Agent Manager: an Agent Manager page with task creation, live activity, verification, approvals, and change review. */
window.__ModuleLoader__.load({
  id: '@local/dsh-agent-manager',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const NS = 'agent-manager'
    const CHANNEL = '/agent-manager'
    const STYLE_ID = 'dsh-agent-manager-styles'

    const dicts = {
      en: {
        'nav.label': 'Agent manager',
        'page.title': 'Agent manager',
        'page.subtitle': 'Run coding tasks as isolated DSH sessions, watch their activity, review file changes, and let verification failures guide repair rounds.',
        'page.total': 'total',
        'page.runningCount': 'running',
        'page.completedCount': 'completed',
        'page.failedCount': 'failed',
        'page.refresh': 'Refresh',
        'page.refreshing': 'Refreshing…',
        'page.newTask': 'New task',
        'page.loading': 'Loading tasks…',
        'page.emptyTitle': 'No tasks yet',
        'page.emptyHint': 'Create a task with a working directory and an optional verification command. Its agent runs in a separate session.',
        'page.loadError': 'Could not load Agent Manager',
        'page.loadErrorHint': 'Check that the plugin is active, then retry.',
        'page.retry': 'Retry',
        'page.dismiss': 'Dismiss',
        'page.note': 'Tasks are DSH sessions. Approvals are answered in the conversation; file changes made by shell commands are not snapshotted.',
        'page.tasks': 'Tasks',
        'task.updated': 'Updated',
        'task.noTasks': 'No task selected',
        'task.selectHint': 'Select a task from the list, or create a new one.',
        'task.detailsLabel': 'Task details',
        'task.verifyShort': 'No verify',
        'task.loadingDetail': 'Loading task details…',
        'status.running': 'Running',
        'status.waiting_approval': 'Waiting approval',
        'status.verifying': 'Verifying',
        'status.completed': 'Completed',
        'status.failed': 'Failed',
        'status.cancelled': 'Cancelled',
        'status.idle': 'Idle',
        'status.pending': 'Pending',
        'status.spawning': 'Starting…',
        'verify.state.idle': 'Not run',
        'verify.state.running': 'Running',
        'verify.state.passed': 'Passed',
        'verify.state.failed': 'Failed',
        'verify.state.exhausted': 'Exhausted',
        'create.title': 'New task',
        'create.hint': 'Each task gets its own DSH session and working directory.',
        'create.goal': 'Goal',
        'create.goalPlaceholder': 'Describe what the agent should do…',
        'create.cwd': 'Working directory',
        'create.cwdPlaceholder': 'Absolute path, e.g. D:\\projects\\app',
        'create.verify': 'Verification command',
        'create.verifyPlaceholder': 'Optional, e.g. npm test',
        'create.autoVerify': 'Run verification automatically after each completed turn',
        'create.useApi': 'Use API model',
        'create.useApiUnavailable': 'configure API settings first',
        'create.teamTitle': 'Agent team',
        'create.teamHint': 'The lead plans and coordinates the team. Each worker runs as an independent DSH subagent with its own role and model, reports back to the lead, and can share the team task board.',
        'create.teamCount': 'agents',
        'create.addAgent': 'Add worker agent',
        'create.agentLimit': 'Up to 8 agents per task.',
        'create.removeAgent': 'Remove',
        'agent.lead': 'Lead',
        'agent.worker': 'Worker',
        'agent.roleLabel': 'Role and instructions',
        'agent.rolePlaceholder': 'Describe what this agent is best at and what it should do…',
        'agent.modelLabel': 'Model',
        'agent.presetLabel': 'Role preset',
        'agent.preset.custom': 'Custom',
        'agent.preset.lead': 'Team lead / coordinator',
        'agent.preset.researcher': 'Researcher',
        'agent.preset.engineer': 'Engineer / implementer',
        'agent.preset.reviewer': 'Reviewer',
        'agent.preset.tester': 'Tester',
        'agent.preset.architect': 'Architect / planner',
        'agent.preset.writer': 'Technical writer',
        'agent.role.lead': 'Coordinate the team and own the final result. Break the goal into clear workstreams, keep each worker focused on its strengths, resolve conflicts, check the integrated result against the goal, and deliver a concise final answer.',
        'agent.role.researcher': 'Investigate the codebase, documentation, and environment to gather the facts the team needs. Find relevant files, symbols, constraints, and risks; verify assumptions instead of guessing. Report concise, actionable findings with file paths and line references. Prefer reading and searching over editing.',
        'agent.role.engineer': 'Implement the required changes with focused, high-quality edits. Read the relevant code before editing, follow existing conventions, run targeted checks, and report exactly which files changed, which commands were run, and any remaining issues.',
        'agent.role.reviewer': 'Review the work produced by the team for correctness, edge cases, security risks, regressions, and maintainability. Inspect the code and diffs, run checks when useful, and report concrete issues with file and line references and suggested fixes. Do not rewrite the whole solution.',
        'agent.role.tester': 'Design and run checks that prove whether the task goal is met. Reproduce failures, report exact commands, inputs, expected versus actual results, and suggest the smallest fix. Prefer checks that fail before the fix and pass afterward.',
        'agent.role.architect': 'Design the solution approach before implementation. Identify constraints, compare options and trade-offs, define the file-level impact, and propose the simplest sound design. Flag risks and open questions clearly.',
        'agent.role.writer': 'Write clear, accurate user-facing documentation, README updates, usage examples, and change notes based on the completed work. Match the project style and structure.',
        'agent.teamTask': 'Team task',
        'agent.output': 'Last result',
        'agent.roleEmpty': 'No role instructions.',
        'deepDive.mode': 'Task mode',
        'deepDive.standard': 'Standard task',
        'deepDive.deep': 'Deep dive (Solver → Critic → Verifier)',
        'deepDive.badge': 'Deep dive',
        'deepDive.hint': 'The Solver proposes a root-cause hypothesis and minimal fix; a fresh Critic attacks it with concrete counterexamples; a fresh Verifier runs objective checks. High-severity findings or verification failures loop back to the Solver, up to the round limit. Repeated identical failures trip a circuit breaker and report residual risk.',
        'deepDive.problem': 'Problem',
        'deepDive.problemPlaceholder': 'Describe the bug or hard problem to crack…',
        'deepDive.repro': 'Reproduction clues',
        'deepDive.reproPlaceholder': 'Failing command or test, logs, expected vs actual, known suspects, steps to reproduce…',
        'deepDive.teamTitle': 'Deep-dive team',
        'deepDive.teamHint': 'Three fixed roles, each with a clean context and its own model: Solver (the root session), Critic and Verifier (fresh isolated subagents every round).',
        'deepDive.roles.solver': 'Solver',
        'deepDive.roles.critic': 'Critic',
        'deepDive.roles.verifier': 'Verifier',
        'deepDive.role.solver': 'Own the root-cause analysis and fix. Investigate the problem, reproduce it, identify the root cause, implement the smallest sound fix, and explain evidence, changes, and remaining uncertainties.',
        'deepDive.role.critic': 'Attack the solution. Construct concrete counterexamples, race conditions, privilege/security issues, rollback/migration risks, edge cases, and missing validation. Inspect the actual code and only report substantiated findings; separate confirmed flaws from residual risks. Never answer with vague approval.',
        'deepDive.role.verifier': 'Verify the solution with evidence. Run the reproduction, unit tests, stress checks, and static checks that matter. Report exact commands, exit codes, observed results, and any failures; never claim a check passed without running it.',
        'deepDive.verifyLabel': 'Objective verification command (optional)',
        'deepDive.maxRounds': 'Max rounds',
        'deepDive.maxRoundsHint': 'Stop the loop and report residual risk after this many rounds without convergence.',
        'deepDive.invalidRounds': 'Max rounds must be an integer from 1 to 10.',
        'deepDive.section': 'Deep dive',
        'deepDive.round': 'Round',
        'deepDive.stage.idle': 'Idle',
        'deepDive.stage.solving': 'Solving',
        'deepDive.stage.criticizing': 'Critic attacking',
        'deepDive.stage.verifying': 'Verifying',
        'deepDive.stage.repairing': 'Repairing',
        'deepDive.stage.done': 'Verification passed',
        'deepDive.stage.circuit-broken': 'Circuit broken',
        'deepDive.stage.failed': 'Failed',
        'deepDive.stage.cancelled': 'Cancelled',
        'deepDive.verdict.passed': 'Converged',
        'deepDive.verdict.continue': 'Continuing',
        'deepDive.verdict.circuit-broken': 'Circuit broken',
        'deepDive.hypothesis': 'Hypothesis',
        'deepDive.patchDiff': 'Patch diff',
        'deepDive.criticFindings': 'Critic findings',
        'deepDive.noFindings': 'No concrete findings',
        'deepDive.residualRisks': 'Residual risks',
        'deepDive.verifierStatus': 'Verifier',
        'deepDive.evidenceLog': 'Evidence log',
        'deepDive.hostVerify': 'Host verification',
        'deepDive.hostVerifyExit': 'exit code',
        'deepDive.report': 'Final report',
        'deepDive.finalSolution': 'Final solution',
        'deepDive.changeSummary': 'Change summary',
        'deepDive.verifiedBoundaries': 'Verified boundaries',
        'deepDive.uncoveredRisks': 'Unresolved residual risks',
        'deepDive.tokens': 'Tokens',
        'deepDive.roundUsage': 'Round tokens',
        'deepDive.noRounds': 'No evaluation round yet.',
        'deepDive.bestRound': 'Best round',
        'deepDive.breaker.max-rounds': 'Reached the maximum number of rounds without convergence.',
        'deepDive.breaker.repeated-verifier-failure': 'Verifier failed twice with highly repetitive evidence; the loop was stopped to avoid wasting tokens.',
        'error.deepDiveBusy': 'Wait for the deep-dive evaluation to finish or cancel the task first.',
        'error.deepDiveBreaker': 'Deep-dive stopped by its circuit breaker; see the unresolved risk report.',
        'error.deepDiveFailed': 'Deep-dive evaluation failed.',
        'swarm.modeLabel': 'Swarm (parallel named Workers)',
        'swarm.badge': 'Swarm',
        'swarm.hint': 'The Coordinator scans the workspace and splits the goal into named Workers with disjoint explicit file scopes. Workers run in parallel (capped by max concurrency), enforce scope and per-file write locks, and coordinate through the shared message board. One global Verifier checks the integrated result; optional Git worktrees isolate every Worker.',
        'swarm.goal': 'Total goal',
        'swarm.goalPlaceholder': 'Describe the large task to split across parallel workers…',
        'swarm.verifyLabel': 'Global verification command (optional)',
        'swarm.teamTitle': 'Swarm team',
        'swarm.teamHint': 'Coordinator (root session) scans and plans; each dynamic named Worker inherits the Worker default model and its own clean context; the global Verifier is a fresh subagent. Swarm board tools let Workers publish interface changes, blockers, and dependency readiness.',
        'swarm.roles.coordinator': 'Coordinator',
        'swarm.roles.worker': 'Worker (default)',
        'swarm.roles.verifier': 'Verifier',
        'swarm.role.coordinator': 'You are the Coordinator. Inspect the workspace, split the total goal into independent workstreams, assign each named Worker a disjoint explicit file scope, and return a structured plan. Do not implement the changes yourself.',
        'swarm.role.worker': 'You are a named Worker in a swarm. Work only toward your assigned goal and only on the files in your whitelist. Publish interface changes and cross-module blockers to the shared board, and never modify files outside your scope.',
        'swarm.role.verifier': 'You are the global Verifier for a swarm task. After all Workers finish, verify the integrated result across the whole workspace with real commands and evidence, and return PASS/FAIL plus unresolved issues. Do not modify implementation files.',
        'swarm.maxConcurrency': 'Max parallel workers',
        'swarm.maxConcurrencyHint': 'Bounded Worker pool size (1–10, default 3); extra Workers stay queued.',
        'swarm.invalidConcurrency': 'Max parallel workers must be an integer from 1 to 10.',
        'swarm.isolation': 'Isolation',
        'swarm.useWorktree': 'Use Git worktree isolation (optional)',
        'swarm.useWorktreeHint': 'Each Worker gets .swarm/worktrees/<name>; after all finish the Host merges scope files back in plan order and stops with CONFLICT on conflicts.',
        'swarm.isolationHint': 'By default, file scopes are explicit and zero-overlap; every write is real-path guarded and write-locked, and shell/search/subagent tools are denied for Workers. Worktree mode additionally isolates every Worker in its own Git worktree.',
        'swarm.section': 'Swarm',
        'swarm.plan': 'Coordinator plan',
        'swarm.noPlan': 'Waiting for the Coordinator to scan the workspace and return a zero-overlap plan.',
        'swarm.verificationFocus': 'Verification focus',
        'swarm.noFailedTracks': 'No failed tracks to retry.',
        'swarm.planAttempts': 'Plan attempts',
        'swarm.coordinator': 'Coordinator',
        'swarm.verifier': 'Verifier',
        'swarm.workerTracks': 'Worker tracks',
        'swarm.noWorkers': 'No workers planned yet.',
        'swarm.board': 'Shared message board',
        'swarm.boardEmpty': 'No board messages yet.',
        'swarm.boardFilterAuthor': 'From',
        'swarm.boardFilterTopic': 'Topic',
        'swarm.boardAll': 'All',
        'swarm.boardAckPending': 'ack pending',
        'swarm.boardAckDone': 'acknowledged',
        'swarm.topic.interface_change': 'Interface change',
        'swarm.topic.dependency_ready': 'Dependency ready',
        'swarm.topic.blocker': 'Blocker',
        'swarm.topic.question': 'Question',
        'swarm.topic.done': 'Done',
        'swarm.topic.failed': 'Failed',
        'swarm.workerStatus.queued': 'Queued',
        'swarm.workerStatus.running': 'Running',
        'swarm.workerStatus.waiting': 'Waiting for dependency',
        'swarm.workerStatus.done': 'Done',
        'swarm.workerStatus.failed': 'Failed',
        'swarm.workerStatus.timed_out': 'Timed out',
        'swarm.workerStatus.cancelled': 'Cancelled',
        'swarm.stage.idle': 'Idle',
        'swarm.stage.planning': 'Planning',
        'swarm.stage.dispatching': 'Dispatching',
        'swarm.stage.running': 'Running',
        'swarm.stage.waiting': 'Waiting for dependency',
        'swarm.stage.verifying': 'Global verifying',
        'swarm.stage.passed': 'Passed',
        'swarm.stage.failed': 'Failed',
        'swarm.stage.partial_success': 'Partial success',
        'swarm.stage.cancelled': 'Cancelled',
        'swarm.verifierStatus.pending': 'Pending',
        'swarm.verifierStatus.running': 'Running',
        'swarm.verifierStatus.passed': 'Passed',
        'swarm.verifierStatus.failed': 'Failed',
        'swarm.verifierStatus.error': 'Error',
        'swarm.verifierStatus.cancelled': 'Cancelled',
        'swarm.files': 'File scope',
        'swarm.changedFiles': 'Changed files',
        'swarm.goalLabel': 'Goal',
        'swarm.blockers': 'Blockers',
        'swarm.duration': 'Duration',
        'swarm.tokens': 'Tokens',
        'swarm.scope': 'Scope',
        'swarm.verifierResult': 'Unified Verifier',
        'swarm.evidence': 'Evidence log',
        'swarm.unresolved': 'Unresolved issues',
        'swarm.report': 'Final report',
        'swarm.conclusion': 'Overall conclusion',
        'swarm.conclusion.PASS': 'PASS',
        'swarm.conclusion.FAIL': 'FAIL',
        'swarm.conclusion.PARTIAL': 'PARTIAL',
        'swarm.boardHighlights': 'Key cross-module changes (board)',
        'swarm.verifiedBoundaries': 'Verified boundaries',
        'swarm.noReport': 'The final report is generated after the Verifier finishes.',
        'swarm.retryFailed': 'Retry failed tracks',
        'swarm.retrying': 'Retrying…',
        'swarm.retryStarted': 'Failed tracks restarted.',
        'swarm.showDiff': 'View summary diff',
        'swarm.conflict': 'Worktree merge conflict',
        'swarm.worktree': 'Git worktree',
        'swarm.workerCount': 'workers',
        'swarm.boardCount': 'board messages',
        'swarm.verifierNotRun': 'Verifier has not run yet.',
        'swarm.noChangedFiles': 'No changed files reported yet.',
        'verify.swarmHint': 'Swarm tasks are verified by the global Verifier and the optional Host command inside the loop; auto verify is managed by the loop. "Verify now" runs the command once and reports the result without injecting a repair round.',
        'notice.swarmRetried': 'Failed tracks restarted.',
        'error.swarmBusy': 'Wait for the swarm run to finish or cancel the task first.',
        'error.swarmFailed': 'Swarm run failed; see the board and final report.',
        'create.start': 'Start task',
        'create.starting': 'Starting…',
        'create.cancel': 'Cancel',
        'create.required': 'Goal and working directory are required.',
        'detail.open': 'Open conversation',
        'detail.verifyNow': 'Verify now',
        'detail.cancel': 'Cancel task',
        'detail.remove': 'Remove from list',
        'detail.session': 'Session',
        'detail.cwd': 'Directory',
        'detail.created': 'Created',
        'detail.updated': 'Updated',
        'detail.live': 'Live',
        'detail.cold': 'Not loaded',
        'detail.error': 'Task error',
        'detail.state': 'State',
        'detail.model': 'Model',
        'detail.modelDefault': 'DSH default',
        'detail.cancelConfirm': 'Cancel this task? The active turn stops and verification retries stop.',
        'detail.removeConfirm': 'Remove this task from the list? Its snapshots will be deleted; the DSH session is kept.',
        'section.verify': 'Verification',
        'section.team': 'Agent team',
        'section.todos': 'Task list',
        'section.changes': 'Changed files',
        'section.approvals': 'Pending approvals',
        'section.activity': 'Activity',
        'verify.command': 'Verification command',
        'verify.auto': 'Auto verify',
        'verify.save': 'Save',
        'verify.saving': 'Saving…',
        'verify.empty': 'No verification command configured.',
        'verify.attempts': 'Repair rounds',
        'verify.exitCode': 'Last exit code',
        'verify.duration': 'Duration',
        'verify.output': 'Last output',
        'verify.noOutput': 'No output yet.',
        'verify.none': '—',
        'verify.failedHint': 'With auto verify on, a failing verification sends the errors back to the agent, up to the configured retry limit.',
        'verify.deepDiveHint': 'Deep-dive tasks are verified by the Verifier and the optional Host command inside the loop. Auto verify is managed by the loop; "Verify now" runs the command once and reports the result without injecting a repair round.',
        'verify.lastRunAt': 'Last run',
        'verify.repairRound': 'Repair round',
        'verify.exhaustedHint': 'Repair retries are exhausted. Fix the failure and run verification again.',
        'todo.empty': 'No task list yet. The agent can use todo_write to publish one.',
        'todo.progress': 'completed',
        'todo.pending': 'Pending',
        'todo.in_progress': 'In progress',
        'todo.completed': 'Completed',
        'approvals.hint': 'Open the conversation to allow or reject this operation in DSH.',
        'approvals.open': 'Open conversation',
        'approvals.reason': 'Reason',
        'changes.empty': 'No file changes are snapshotted for this task yet.',
        'changes.emptyHint': 'Snapshots are captured before write, edit, apply_patch, write_file, and apply_diff.',
        'changes.undo': 'Undo all',
        'changes.accept': 'Accept all',
        'changes.undoConfirm': 'Restore every snapshotted file to its state before this task?',
        'changes.acceptConfirm': 'Accept all changes and clear the snapshots?',
        'changes.confirm': 'Confirm',
        'changes.cancel': 'Cancel',
        'changes.created': 'created',
        'changes.modified': 'modified',
        'changes.deleted': 'deleted',
        'changes.binary': 'Binary file: preview unavailable.',
        'changes.oversized': 'File is too large to preview.',
        'changes.truncated': 'Diff truncated.',
        'changes.undoFailed': 'Some files could not be restored:',
        'changes.acceptDone': 'Accepted changes and cleared snapshots.',
        'changes.undoDone': 'Restored files from snapshots.',
        'changes.noneDone': 'No text difference to preview.',
        'changes.diffLabel': 'Diff for',
        'changes.lineAdded': 'Added',
        'changes.lineDeleted': 'Deleted',
        'changes.activeHint': 'Wait for the task to finish, or cancel it, before accepting or undoing changes.',
        'log.empty': 'No activity yet.',
        'log.user': 'User',
        'log.verify': 'Auto verify',
        'log.assistant': 'Assistant',
        'log.tool': 'Tool',
        'log.approval': 'Approval',
        'log.turn': 'Turn',
        'log.args': 'Args',
        'log.result': 'Result',
        'log.running': 'running',
        'log.done': 'done',
        'log.error': 'error',
        'log.started': 'started',
        'log.ended': 'ended',
        'reason.completed': 'completed',
        'reason.aborted': 'aborted',
        'reason.blocked': 'blocked',
        'reason.error': 'error',
        'reason.max-tokens': 'max tokens',
        'reason.interrupted': 'interrupted',
        'reason.forked': 'forked',
        'approval.pending': 'pending',
        'approval.allowed': 'allowed',
        'approval.rejected': 'rejected',
        'approval.cancelled': 'cancelled',
        'approval.unavailable': 'unavailable',
        'notice.created': 'Task created.',
        'notice.cancelled': 'Task cancelled.',
        'notice.verifyStarted': 'Verification started.',
        'notice.verifyFinished': 'Verification finished.',
        'notice.saved': 'Verification settings saved.',
        'notice.removed': 'Task removed from the Agent Manager list.',
        'notice.verifyRequired': 'Set a verification command first.',
        'notice.verifyRunning': 'Verification is already running.',
        'error.generic': 'The operation failed.',
        'error.notFound': 'The task no longer exists. The list has been refreshed.',
        'error.openSession': 'Could not open the conversation. Open the session from the sidebar instead.',
        'error.apiNotConfigured': 'Configure the API base URL and model first.',
        'error.apiUnavailable': 'The API model provider is not available.',
        'error.apiModelFailed': 'Could not select the API model for this task.',
        'error.apiTestFailed': 'API connection test failed.',
        'api.button': 'API profiles',
        'api.title': 'API profiles',
        'api.hint': 'Configure multiple OpenAI-compatible chat completions endpoints and models. Each agent in a team can use a different API profile (or the DSH default) so it works with the model that best fits its role.',
        'api.baseURL': 'Base URL',
        'api.baseURLPlaceholder': 'e.g. https://api.deepseek.com or https://api.openai.com/v1',
        'api.apiKey': 'API key',
        'api.apiKeyPlaceholder': 'Leave blank to keep the saved key',
        'api.apiKeyPlaceholderEmpty': 'Enter API key (optional for local endpoints)',
        'api.apiKeySaved': 'Saved key',
        'api.apiKeyEnv': 'Using environment key',
        'api.apiKeyNone': 'No key set',
        'api.model': 'Model',
        'api.modelPlaceholder': 'e.g. deepseek-chat or gpt-4o-mini',
        'api.contextWindow': 'Context window',
        'api.maxTokens': 'Max output tokens',
        'api.save': 'Save API settings',
        'api.saving': 'Saving…',
        'api.test': 'Test connection',
        'api.testing': 'Testing…',
        'api.close': 'Close',
        'api.clearKey': 'Clear saved key',
        'api.status.configured': 'API configured',
        'api.status.notConfigured': 'API not configured',
        'api.status.unavailable': 'API provider unavailable',
        'api.urlRequired': 'Base URL and model must both be set, or both be empty.',
        'api.testNoModels': 'Connection succeeded, but the endpoint returned no model list. Enter the model manually.',
        'api.testOk': 'Connection succeeded. Available models:',
        'api.saved': 'API settings saved.',
        'api.keyCleared': 'Saved API key cleared.',
        'api.storageHint': 'Each key is stored in the plugin data folder. Set AGENT_MANAGER_API_KEY to keep it out of the file.',
        'api.add': 'Add API profile',
        'api.empty': 'No API profiles yet. Add one so agents in a team can use an API model.',
        'api.editorNew': 'New API profile',
        'api.editorEdit': 'Edit API profile',
        'api.name': 'Name',
        'api.namePlaceholder': 'e.g. DeepSeek, OpenAI, Local',
        'api.fieldsRequired': 'Base URL and model are required.',
        'api.saveProfile': 'Save profile',
        'api.updated': 'API profile saved.',
        'api.deleted': 'API profile deleted.',
        'api.delete': 'Delete',
        'api.deleteConfirm': 'Delete this API profile?',
        'api.confirmDelete': 'Delete profile',
        'api.cancel': 'Cancel',
        'api.providerUnavailable': 'The API model provider is unavailable in this DSH session; agents cannot use API models right now.',
        'error.apiProfileInUse': 'This API profile is used by existing tasks. Remove those tasks before deleting it.',
        'error.workerBusy': 'Wait for the worker agents to finish first.',
        'error.unavailable': 'DSH session management is not available right now.',
        'error.createFailed': 'Could not create a DSH session for this task.',
        'error.startFailed': 'The task session was created but the prompt could not be started.',
        'error.verifyRunningConflict': 'Verification is still running.',
        'error.cancelBeforeRemove': 'Cancel the task before removing it.',
        'error.conflict': 'The operation conflicts with the current task state.',
        'error.goalRequired': 'Task goal is required.',
        'error.cwdMissing': 'The working directory does not exist or is not a directory.',
        'error.cwdRequired': 'Working directory is required.',
        'error.badRequest': 'The request was not accepted. Check the task fields.',
        'error.cancelled': 'Cancelled.',
        'error.verifyExhausted': 'Verification failed after the configured repair retries.',
        'error.verifyFailed': 'Verification failed.',
        'error.turnEnded': 'The task stopped because the turn ended.',
        'error.turnAborted': 'The task stopped because the turn was aborted.',
        'time.justNow': 'just now',
      },
      zh: {
        'nav.label': '智能体管理器',
        'page.title': '智能体管理器',
        'page.subtitle': '把编码任务作为独立的 DSH 会话运行，查看执行动态、审查文件改动，并让验证失败自动进入修复轮次。',
        'page.total': '个任务',
        'page.runningCount': '运行中',
        'page.completedCount': '已完成',
        'page.failedCount': '失败',
        'page.refresh': '刷新',
        'page.refreshing': '刷新中…',
        'page.newTask': '新建任务',
        'page.loading': '正在加载任务…',
        'page.emptyTitle': '还没有任务',
        'page.emptyHint': '填写工作目录和可选的验证命令来创建任务，它的智能体会在独立会话中运行。',
        'page.loadError': '无法加载智能体管理器',
        'page.loadErrorHint': '请确认插件已启用，然后重试。',
        'page.retry': '重试',
        'page.dismiss': '关闭',
        'page.note': '任务就是 DSH 会话。审批在会话里回答；shell 命令对文件的改动不在逐文件快照范围内。',
        'page.tasks': '任务',
        'task.updated': '更新于',
        'task.noTasks': '未选择任务',
        'task.selectHint': '从左侧选择任务，或新建一个任务。',
        'task.detailsLabel': '任务详情',
        'task.verifyShort': '未配置验证',
        'task.loadingDetail': '正在加载任务详情…',
        'status.running': '运行中',
        'status.waiting_approval': '等待审批',
        'status.verifying': '验证中',
        'status.completed': '已完成',
        'status.failed': '失败',
        'status.cancelled': '已取消',
        'status.idle': '空闲',
        'status.pending': '等待启动',
        'status.spawning': '启动中…',
        'verify.state.idle': '未运行',
        'verify.state.running': '运行中',
        'verify.state.passed': '通过',
        'verify.state.failed': '失败',
        'verify.state.exhausted': '重试耗尽',
        'create.title': '新建任务',
        'create.hint': '每个任务拥有独立的 DSH 会话和工作目录。',
        'create.goal': '目标',
        'create.goalPlaceholder': '描述希望智能体完成的事情…',
        'create.cwd': '工作目录',
        'create.cwdPlaceholder': '绝对路径，例如 D:\\projects\\app',
        'create.verify': '验证命令',
        'create.verifyPlaceholder': '可选，例如 npm test',
        'create.autoVerify': '每轮对话结束后自动运行验证',
        'create.useApi': '使用 API 模型',
        'create.useApiUnavailable': '请先配置 API 设置',
        'create.teamTitle': '智能体团队',
        'create.teamHint': 'Lead 负责整体规划与协调；每个协作 agent 作为独立的 DSH 子代理，按自己的角色和模型工作，把结果汇报给 Lead，并共享团队任务板。',
        'create.teamCount': '个 agent',
        'create.addAgent': '添加协作 agent',
        'create.agentLimit': '每个任务最多 8 个 agent。',
        'create.removeAgent': '移除',
        'agent.lead': 'Lead',
        'agent.worker': '协作 agent',
        'agent.roleLabel': '角色与职责',
        'agent.rolePlaceholder': '描述这个 agent 最擅长什么、负责做什么…',
        'agent.modelLabel': '模型',
        'agent.presetLabel': '角色预设',
        'agent.preset.custom': '自定义',
        'agent.preset.lead': '团队 Lead / 协调者',
        'agent.preset.researcher': '调研员',
        'agent.preset.engineer': '工程师 / 实现者',
        'agent.preset.reviewer': '评审员',
        'agent.preset.tester': '测试员',
        'agent.preset.architect': '架构师 / 规划者',
        'agent.preset.writer': '技术文档作者',
        'agent.role.lead': '协调团队并负责最终交付。把目标拆成清晰的工作流，让每个协作 agent 聚焦自己最擅长的部分，处理分歧，对照目标检查整合结果，并给出简洁的最终答案。',
        'agent.role.researcher': '调研代码库、文档和运行环境，为团队提供可靠事实。找到相关文件、符号、约束和风险；验证假设而不是猜测。用简洁、可执行的结论汇报发现，并给出文件路径和行号引用。优先阅读和搜索，不要急于修改代码。',
        'agent.role.engineer': '以聚焦、高质量的修改实现所需变更。修改前先阅读相关代码，遵循现有约定，运行有针对性的检查，并准确汇报改动了哪些文件、运行了哪些命令以及遗留问题。',
        'agent.role.reviewer': '评审团队产出的工作，重点检查正确性、边界情况、安全风险、回归和维护性。检查代码与差异，必要时运行检查，并给出带文件/行号引用和修复建议的具体问题。不要重写整个方案。',
        'agent.role.tester': '设计并运行能证明任务目标是否达成的检查。复现失败，报告准确的命令、输入、预期与实际结果，并建议最小修复。优先选择修复前失败、修复后通过的检查。',
        'agent.role.architect': '在实现前设计解决方案。识别约束，比较可选方案与取舍，明确文件级影响，提出最简单且可靠的方案，并清楚标出风险与待确认问题。',
        'agent.role.writer': '基于已完成的工作撰写清晰、准确的用户文档、README 更新、使用示例和变更说明。沿用项目已有的语气和结构。',
        'agent.teamTask': '团队任务',
        'agent.output': '最近结果',
        'agent.roleEmpty': '未填写角色说明。',
        'deepDive.mode': '任务模式',
        'deepDive.standard': '标准任务',
        'deepDive.deep': '深度攻坚（Solver → Critic → Verifier）',
        'deepDive.badge': '深度攻坚',
        'deepDive.hint': 'Solver 提出根因假设与最小修复；全新的 Critic 用具体反例挑刺；全新的 Verifier 运行客观检查。高危问题或验真失败会把证据回传给 Solver 继续修复，直到收敛或达到轮次上限。连续两轮验真失败且证据高度重复时触发熔断，输出残余风险报告。',
        'deepDive.problem': '问题',
        'deepDive.problemPlaceholder': '描述要攻克的 Bug 或高难度问题…',
        'deepDive.repro': '复现线索',
        'deepDive.reproPlaceholder': '失败的测试/命令、日志、预期与实际、已知可疑点、复现步骤…',
        'deepDive.teamTitle': '深度攻坚团队',
        'deepDive.teamHint': '三个固定角色，各自拥有干净上下文和独立模型：Solver（根会话）、Critic 与 Verifier（每轮全新隔离的子代理）。',
        'deepDive.roles.solver': 'Solver 攻坚者',
        'deepDive.roles.critic': 'Critic 挑刺者',
        'deepDive.roles.verifier': 'Verifier 验证者',
        'deepDive.role.solver': '负责根因分析与修复。调查问题、复现它、定位根因、实现最小且可靠的修复，并说明证据、改动和遗留的不确定性。',
        'deepDive.role.critic': '攻击这个方案。构造具体的反例、竞态条件、权限/安全问题、回滚/迁移风险、边界情况和缺失的校验。检查真实代码，只报告有依据的问题，把已确认缺陷和残余风险区分开。不要给出含糊的“看起来不错”。',
        'deepDive.role.verifier': '用证据验证方案。运行复现、单元测试、压力检查和必要的静态检查，报告准确的命令、退出码、观察到的结果和失败项；没有真正运行过的检查不得声称通过。',
        'deepDive.verifyLabel': '客观验证命令（可选）',
        'deepDive.maxRounds': '最大轮次',
        'deepDive.maxRoundsHint': '达到轮次仍未收敛时停止循环并输出残余风险报告。',
        'deepDive.invalidRounds': '最大轮次必须是 1 到 10 的整数。',
        'deepDive.section': '深度攻坚',
        'deepDive.round': '轮次',
        'deepDive.stage.idle': '空闲',
        'deepDive.stage.solving': '思考中',
        'deepDive.stage.criticizing': '挑刺中',
        'deepDive.stage.verifying': '验真中',
        'deepDive.stage.repairing': '修复中',
        'deepDive.stage.done': '验真通过',
        'deepDive.stage.circuit-broken': '已熔断',
        'deepDive.stage.failed': '失败',
        'deepDive.stage.cancelled': '已取消',
        'deepDive.verdict.passed': '已收敛',
        'deepDive.verdict.continue': '继续迭代',
        'deepDive.verdict.circuit-broken': '已熔断',
        'deepDive.hypothesis': '根因假设 / 方案',
        'deepDive.patchDiff': '补丁 Diff',
        'deepDive.criticFindings': 'Critic 反例',
        'deepDive.noFindings': '未发现具体反例',
        'deepDive.residualRisks': '残余风险',
        'deepDive.verifierStatus': 'Verifier',
        'deepDive.evidenceLog': '验真证据',
        'deepDive.hostVerify': 'Host 客观验证',
        'deepDive.hostVerifyExit': '退出码',
        'deepDive.report': '最终报告',
        'deepDive.finalSolution': '最终方案',
        'deepDive.changeSummary': '改动摘要',
        'deepDive.verifiedBoundaries': '已验证边界',
        'deepDive.uncoveredRisks': '未解决的残余风险',
        'deepDive.tokens': 'Token 消耗',
        'deepDive.roundUsage': '本轮 Token',
        'deepDive.noRounds': '尚无评估轮次。',
        'deepDive.bestRound': '最佳轮次',
        'deepDive.breaker.max-rounds': '达到最大轮次仍未收敛。',
        'deepDive.breaker.repeated-verifier-failure': '连续两轮验真失败且证据高度重复，已停止循环以避免继续消耗 Token。',
        'error.deepDiveBusy': '请等待深度攻坚评估完成，或先取消任务。',
        'error.deepDiveBreaker': '深度攻坚已触发熔断，请查看未解决的残余风险报告。',
        'error.deepDiveFailed': '深度攻坚评估失败。',
        'swarm.modeLabel': '蜂群模式（多 Worker 并行）',
        'swarm.badge': '蜂群',
        'swarm.hint': 'Coordinator 扫描工作区，把总目标拆成多个具名 Worker，并为每个 Worker 分配互不重叠的显式文件白名单。Worker 按最大并发数并行执行，受文件范围、真实路径校验与单文件写锁保护，并通过共享消息板互通接口变更、阻塞与依赖就绪。最后由统一 Verifier 全局验收；可选 Git Worktree 为每个 Worker 提供独立工作树。',
        'swarm.goal': '总目标',
        'swarm.goalPlaceholder': '描述要横向拆解给多个 Worker 并行完成的大任务…',
        'swarm.verifyLabel': '全局验收命令（可选）',
        'swarm.teamTitle': '蜂群团队',
        'swarm.teamHint': 'Coordinator（根会话）负责扫描与拆解；动态生成的具名 Worker 继承默认 Worker 模型并拥有独立上下文；全局 Verifier 是全新子代理。Worker 通过 swarm 消息板工具发布接口变更、阻塞和依赖就绪消息。',
        'swarm.roles.coordinator': 'Coordinator 拆解者',
        'swarm.roles.worker': 'Worker 默认模型',
        'swarm.roles.verifier': 'Verifier 验收者',
        'swarm.role.coordinator': '你是 Coordinator。检查工作区，把总目标拆成独立的工作轨道，为每个具名 Worker 分配互不重叠的显式文件白名单，并返回结构化计划。不要自己实现改动。',
        'swarm.role.worker': '你是蜂群中的具名 Worker。只围绕分配给你的目标、只修改白名单内的文件；接口变更和跨模块阻塞必须发布到共享消息板；绝不能修改范围外的文件。',
        'swarm.role.verifier': '你是蜂群任务的全局 Verifier。所有 Worker 完成后，用真实命令和证据跨整个工作区验证整合结果，返回 PASS/FAIL 与未解决问题。不要修改实现文件。',
        'swarm.maxConcurrency': '最大并发 Worker 数',
        'swarm.maxConcurrencyHint': '受限 Worker 池大小（1–10，默认 3）；超出的 Worker 排队等待。',
        'swarm.invalidConcurrency': '最大并发 Worker 数必须是 1 到 10 的整数。',
        'swarm.isolation': '隔离方式',
        'swarm.useWorktree': '使用 Git Worktree 隔离（可选）',
        'swarm.useWorktreeHint': '每个 Worker 使用 .swarm/worktrees/<name>；全部完成后由 Host 按计划顺序把白名单文件合并回主工作区，冲突时停止并标记 CONFLICT。',
        'swarm.isolationHint': '默认：文件白名单显式且零重叠，所有写入都做真实路径校验与单文件写锁，Worker 禁用 shell/搜索/子代理工具。Worktree 模式会额外把每个 Worker 隔离在独立 Git 工作树中。',
        'swarm.section': '蜂群模式',
        'swarm.plan': 'Coordinator 拆解计划',
        'swarm.noPlan': '等待 Coordinator 扫描工作区并返回零重叠的拆解计划。',
        'swarm.verificationFocus': '验收关注点',
        'swarm.noFailedTracks': '没有可重试的失败轨道。',
        'swarm.planAttempts': '计划尝试',
        'swarm.coordinator': 'Coordinator',
        'swarm.verifier': 'Verifier',
        'swarm.workerTracks': 'Worker 轨道',
        'swarm.noWorkers': '尚未生成 Worker。',
        'swarm.board': '共享消息板',
        'swarm.boardEmpty': '还没有消息。',
        'swarm.boardFilterAuthor': '发送者',
        'swarm.boardFilterTopic': '主题',
        'swarm.boardAll': '全部',
        'swarm.boardAckPending': '等待确认',
        'swarm.boardAckDone': '已确认',
        'swarm.topic.interface_change': '接口变更',
        'swarm.topic.dependency_ready': '依赖就绪',
        'swarm.topic.blocker': '阻塞',
        'swarm.topic.question': '提问',
        'swarm.topic.done': '完成',
        'swarm.topic.failed': '失败',
        'swarm.workerStatus.queued': '排队中',
        'swarm.workerStatus.running': '执行中',
        'swarm.workerStatus.waiting': '等待依赖',
        'swarm.workerStatus.done': '完成',
        'swarm.workerStatus.failed': '失败',
        'swarm.workerStatus.timed_out': '超时',
        'swarm.workerStatus.cancelled': '已取消',
        'swarm.stage.idle': '空闲',
        'swarm.stage.planning': '拆解规划中',
        'swarm.stage.dispatching': '分发中',
        'swarm.stage.running': '并行执行中',
        'swarm.stage.waiting': '等待依赖',
        'swarm.stage.verifying': '全局验收中',
        'swarm.stage.passed': '通过',
        'swarm.stage.failed': '失败',
        'swarm.stage.partial_success': '部分成功',
        'swarm.stage.cancelled': '已取消',
        'swarm.verifierStatus.pending': '待执行',
        'swarm.verifierStatus.running': '验收中',
        'swarm.verifierStatus.passed': '通过',
        'swarm.verifierStatus.failed': '失败',
        'swarm.verifierStatus.error': '错误',
        'swarm.verifierStatus.cancelled': '已取消',
        'swarm.files': '文件白名单',
        'swarm.changedFiles': '改动文件',
        'swarm.goalLabel': '目标',
        'swarm.blockers': '阻塞项',
        'swarm.duration': '耗时',
        'swarm.tokens': 'Token',
        'swarm.scope': '范围',
        'swarm.verifierResult': '统一 Verifier 验收',
        'swarm.evidence': '证据日志',
        'swarm.unresolved': '未解决事项',
        'swarm.report': '最终报告',
        'swarm.conclusion': '总体结论',
        'swarm.conclusion.PASS': '通过（PASS）',
        'swarm.conclusion.FAIL': '失败（FAIL）',
        'swarm.conclusion.PARTIAL': '部分完成（PARTIAL）',
        'swarm.boardHighlights': '关键跨模块变更（来自消息板）',
        'swarm.verifiedBoundaries': '已验证边界',
        'swarm.noReport': 'Verifier 完成后会生成最终报告。',
        'swarm.retryFailed': '重试失败轨道',
        'swarm.retrying': '重试中…',
        'swarm.retryStarted': '失败的轨道已重新启动。',
        'swarm.showDiff': '查看汇总 Diff',
        'swarm.conflict': 'Worktree 合并冲突',
        'swarm.worktree': 'Git Worktree',
        'swarm.workerCount': '个 Worker',
        'swarm.boardCount': '条消息',
        'swarm.verifierNotRun': 'Verifier 尚未运行。',
        'swarm.noChangedFiles': '尚未报告改动文件。',
        'verify.swarmHint': '蜂群任务由全局 Verifier 和可选的 Host 验证命令在流程内完成验收，自动验证由蜂群流程管理；「立即验证」只运行一次命令并报告结果，不会注入修复轮次。',
        'notice.swarmRetried': '失败的轨道已重新启动。',
        'error.swarmBusy': '请等待蜂群任务运行结束，或先取消任务。',
        'error.swarmFailed': '蜂群任务运行失败，请查看消息板与最终报告。',
        'create.start': '开始任务',
        'create.starting': '正在启动…',
        'create.cancel': '取消',
        'create.required': '目标和工作目录为必填项。',
        'detail.open': '打开会话',
        'detail.verifyNow': '立即验证',
        'detail.cancel': '取消任务',
        'detail.remove': '从列表移除',
        'detail.session': '会话',
        'detail.cwd': '目录',
        'detail.created': '创建于',
        'detail.updated': '更新于',
        'detail.live': '已加载',
        'detail.cold': '未加载',
        'detail.error': '任务错误',
        'detail.state': '状态',
        'detail.model': '模型',
        'detail.modelDefault': 'DSH 默认模型',
        'detail.cancelConfirm': '取消此任务？当前轮次会停止，验证重试也会停止。',
        'detail.removeConfirm': '从列表移除此任务？其快照会被删除；DSH 会话保留。',
        'section.verify': '验证',
        'section.team': '智能体团队',
        'section.todos': '任务清单',
        'section.changes': '文件改动',
        'section.approvals': '待审批操作',
        'section.activity': '执行动态',
        'verify.command': '验证命令',
        'verify.auto': '自动验证',
        'verify.save': '保存',
        'verify.saving': '正在保存…',
        'verify.empty': '未配置验证命令。',
        'verify.attempts': '修复轮次',
        'verify.exitCode': '上次退出码',
        'verify.duration': '耗时',
        'verify.output': '上次输出',
        'verify.noOutput': '暂无输出。',
        'verify.none': '—',
        'verify.failedHint': '开启自动验证时，验证失败会把错误发回给智能体，直到达到配置的重试上限。',
        'verify.deepDiveHint': '深度攻坚任务由循环内的 Verifier 和可选的 Host 验证命令负责验真，自动验证由攻坚循环管理；「立即验证」只运行一次命令并报告结果，不会注入修复轮次。',
        'verify.lastRunAt': '上次运行',
        'verify.repairRound': '修复轮次',
        'verify.exhaustedHint': '修复重试已耗尽。请修复失败后再运行验证。',
        'todo.empty': '还没有任务清单。智能体可以用 todo_write 发布。',
        'todo.progress': '已完成',
        'todo.pending': '待办',
        'todo.in_progress': '进行中',
        'todo.completed': '已完成',
        'approvals.hint': '请打开会话，在 DSH 中允许或拒绝此操作。',
        'approvals.open': '打开会话',
        'approvals.reason': '原因',
        'changes.empty': '该任务暂无可审查的文件改动快照。',
        'changes.emptyHint': '快照在 write、edit、apply_patch、write_file、apply_diff 执行前保存。',
        'changes.undo': '全部撤销',
        'changes.accept': '全部接受',
        'changes.undoConfirm': '将所有快照文件恢复到任务开始前的状态？',
        'changes.acceptConfirm': '接受全部改动并清除快照？',
        'changes.confirm': '确认',
        'changes.cancel': '取消',
        'changes.created': '新建',
        'changes.modified': '修改',
        'changes.deleted': '删除',
        'changes.binary': '二进制文件：无法预览。',
        'changes.oversized': '文件过大，无法预览。',
        'changes.truncated': 'Diff 已截断。',
        'changes.undoFailed': '部分文件无法恢复：',
        'changes.acceptDone': '已接受改动并清除快照。',
        'changes.undoDone': '已从快照恢复文件。',
        'changes.noneDone': '没有可对比的文本差异。',
        'changes.diffLabel': '差异：',
        'changes.lineAdded': '新增',
        'changes.lineDeleted': '删除',
        'changes.activeHint': '请等待任务结束或取消任务后再接受或撤销改动。',
        'log.empty': '暂无执行动态。',
        'log.user': '用户',
        'log.verify': '自动验证',
        'log.assistant': '助手',
        'log.tool': '工具',
        'log.approval': '审批',
        'log.turn': '轮次',
        'log.args': '参数',
        'log.result': '结果',
        'log.running': '运行中',
        'log.done': '完成',
        'log.error': '错误',
        'log.started': '开始',
        'log.ended': '结束',
        'reason.completed': '完成',
        'reason.aborted': '中止',
        'reason.blocked': '被阻止',
        'reason.error': '错误',
        'reason.max-tokens': '达到最大 token',
        'reason.interrupted': '被中断',
        'reason.forked': '已分叉',
        'approval.pending': '待审批',
        'approval.allowed': '已允许',
        'approval.rejected': '已拒绝',
        'approval.cancelled': '已取消',
        'approval.unavailable': '不可用',
        'notice.created': '任务已创建。',
        'notice.cancelled': '任务已取消。',
        'notice.verifyStarted': '验证已开始。',
        'notice.verifyFinished': '验证已完成。',
        'notice.saved': '验证设置已保存。',
        'notice.removed': '已从智能体管理器列表移除任务。',
        'notice.verifyRequired': '请先配置验证命令。',
        'notice.verifyRunning': '验证已在运行中。',
        'error.generic': '操作失败。',
        'error.notFound': '任务已不存在，列表已刷新。',
        'error.openSession': '无法打开会话，请从侧边栏打开该会话。',
        'error.apiNotConfigured': '请先配置 API 地址和模型。',
        'error.apiUnavailable': 'API 模型提供方当前不可用。',
        'error.apiModelFailed': '无法为这个任务选择 API 模型。',
        'error.apiTestFailed': 'API 连接测试失败。',
        'api.button': 'API 配置',
        'api.title': 'API 配置',
        'api.hint': '配置多个 OpenAI 兼容的 Chat Completions 接口和模型。团队里的每个 agent 都可以选择不同的 API 配置（或 DSH 默认模型），让最适合的模型去做最擅长的事。',
        'api.baseURL': '接口地址',
        'api.baseURLPlaceholder': '例如 https://api.deepseek.com 或 https://api.openai.com/v1',
        'api.apiKey': 'API Key',
        'api.apiKeyPlaceholder': '留空则保留已保存的 Key',
        'api.apiKeyPlaceholderEmpty': '输入 API Key（本地服务可留空）',
        'api.apiKeySaved': '已保存的 Key',
        'api.apiKeyEnv': '使用环境变量中的 Key',
        'api.apiKeyNone': '未设置 Key',
        'api.model': '模型',
        'api.modelPlaceholder': '例如 deepseek-chat 或 gpt-4o-mini',
        'api.contextWindow': '上下文窗口',
        'api.maxTokens': '最大输出 tokens',
        'api.save': '保存 API 设置',
        'api.saving': '正在保存…',
        'api.test': '测试连接',
        'api.testing': '正在测试…',
        'api.close': '关闭',
        'api.clearKey': '清除已保存的 Key',
        'api.status.configured': 'API 已配置',
        'api.status.notConfigured': 'API 未配置',
        'api.status.unavailable': 'API 提供方不可用',
        'api.urlRequired': '接口地址和模型需要同时填写，或同时留空。',
        'api.testNoModels': '连接成功，但接口没有返回模型列表，请手动填写模型。',
        'api.testOk': '连接成功，可用模型：',
        'api.saved': 'API 设置已保存。',
        'api.keyCleared': '已清除保存的 API Key。',
        'api.storageHint': '每个 Key 会保存在插件数据目录；设置环境变量 AGENT_MANAGER_API_KEY 可以不写入文件。',
        'api.add': '新增 API 配置',
        'api.empty': '还没有 API 配置。新增一个后，团队里的 agent 就可以使用 API 模型。',
        'api.editorNew': '新增 API 配置',
        'api.editorEdit': '编辑 API 配置',
        'api.name': '名称',
        'api.namePlaceholder': '例如 DeepSeek、OpenAI、本地服务',
        'api.fieldsRequired': '接口地址和模型为必填项。',
        'api.saveProfile': '保存配置',
        'api.updated': 'API 配置已保存。',
        'api.deleted': 'API 配置已删除。',
        'api.delete': '删除',
        'api.deleteConfirm': '删除这个 API 配置？',
        'api.confirmDelete': '删除配置',
        'api.cancel': '取消',
        'api.providerUnavailable': '当前 DSH 会话中 API 模型提供方不可用，agent 暂时不能使用 API 模型。',
        'error.apiProfileInUse': '已有任务使用这个 API 配置，请先移除相关任务再删除。',
        'error.workerBusy': '请等待协作 agent 完成任务。',
        'error.unavailable': '当前无法使用 DSH 会话管理。',
        'error.createFailed': '无法为此任务创建 DSH 会话。',
        'error.startFailed': '任务会话已创建，但提示词未能启动。',
        'error.verifyRunningConflict': '验证仍在运行中。',
        'error.cancelBeforeRemove': '请先取消任务再移除。',
        'error.conflict': '操作与当前任务状态冲突。',
        'error.goalRequired': '请填写任务目标。',
        'error.cwdMissing': '工作目录不存在或不是目录。',
        'error.cwdRequired': '请填写工作目录。',
        'error.badRequest': '请求未被接受，请检查任务字段。',
        'error.cancelled': '已取消。',
        'error.verifyExhausted': '验证在达到修复重试上限后仍然失败。',
        'error.verifyFailed': '验证失败。',
        'error.turnEnded': '轮次结束，任务已停止。',
        'error.turnAborted': '轮次被中止，任务已停止。',
        'time.justNow': '刚刚',
      },
    }

    const CSS = `
.am-page{width:100%;max-width:1240px;margin:0 auto;height:100%;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent;padding:calc(var(--dsh-frame-top-clearance,0px) + 24px) 32px 96px;box-sizing:border-box;color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.55}
.am-page::-webkit-scrollbar{width:10px}
.am-page::-webkit-scrollbar-track{background:transparent}
.am-page::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l2);border-radius:999px;border:2px solid transparent;background-clip:padding-box}
.am-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:16px}
.am-title{margin:0;font-size:24px;line-height:1.25;font-weight:650;letter-spacing:-.01em}
.am-sub{margin:6px 0 0;color:var(--dsw-alias-label-secondary);font-size:13px;max-width:760px}
.am-head-side{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.am-count{color:var(--dsw-alias-label-secondary);font-size:12.5px;white-space:nowrap;font-variant-numeric:tabular-nums}
.am-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 14px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer;white-space:nowrap}
.am-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.am-btn:disabled{opacity:.55;cursor:not-allowed}
.am-btn-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-label-primary));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,var(--dsw-alias-bg-base))}
.am-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-label-primary))}
.am-btn-danger{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 40%,var(--dsw-alias-border-l1))}
.am-btn-danger:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 9%,transparent)}
.am-btn-small{height:28px;padding:0 10px;font-size:12.5px;border-radius:7px}
.am-btn:focus-visible,.am-input:focus-visible,.am-textarea:focus-visible,.am-task:focus-visible,.am-change-head:focus-visible,.am-linkbtn:focus-visible,.am-log:focus-visible,.am-diff:focus-visible,.am-pre:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.am-sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.am-banner{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;border-radius:10px;padding:10px 14px;margin-bottom:14px;font-size:13px;border:1px solid var(--dsw-alias-border-l1)}
.am-banner-error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 40%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 9%,transparent);color:var(--dsw-alias-state-error-primary)}
.am-banner-ok{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 40%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 9%,transparent);color:var(--dsw-alias-state-success-primary)}
.am-linkbtn{border:0;background:none;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12.5px;cursor:pointer;padding:4px 6px;border-radius:6px;white-space:nowrap}
.am-linkbtn:hover{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent)}
.am-panel{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:16px 18px;margin-bottom:16px}
.am-panel-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:10px}
.am-panel-title{margin:0 0 4px;font-size:15px;font-weight:600}
.am-panel-hint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12.5px}
.am-field{display:flex;flex-direction:column;gap:5px;min-width:0;margin-bottom:12px}
.am-field label,.am-label{font-size:12.5px;color:var(--dsw-alias-label-secondary)}
.am-input,.am-textarea{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px}
.am-input{height:36px;padding:0 10px}
.am-textarea{min-height:92px;padding:9px 10px;resize:vertical;line-height:1.55}
.am-input::placeholder,.am-textarea::placeholder{color:var(--dsw-alias-label-tertiary)}
.am-input:disabled,.am-textarea:disabled{opacity:.6}
.am-grid-2{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.am-checkrow{display:inline-flex;align-items:center;gap:8px;font-size:13px;color:var(--dsw-alias-label-primary);cursor:pointer;margin:0 0 12px}
.am-checkrow input{accent-color:var(--dsw-alias-brand-primary);width:15px;height:15px;cursor:pointer}
.am-form-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:4px}
.am-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.am-grow{flex:1 1 220px}
.am-grid{display:grid;grid-template-columns:minmax(260px,340px) minmax(0,1fr);gap:16px;align-items:start}
.am-side{min-width:0}
.am-side-title{margin:0 0 8px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-secondary);letter-spacing:.01em}
.am-task-list{display:flex;flex-direction:column;gap:9px}
.am-task{display:block;width:100%;box-sizing:border-box;text-align:left;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit;padding:12px 14px;cursor:pointer}
.am-task:hover{background:var(--dsw-alias-bg-layer-2)}
.am-task[data-selected="true"]{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-brand-primary) 5%,var(--dsw-alias-bg-layer-1))}
.am-task-top{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
.am-task-title{font-weight:600;font-size:13.5px;overflow-wrap:anywhere;line-height:1.4}
.am-task-path{margin-top:5px;color:var(--dsw-alias-label-tertiary);font-size:12px;overflow-wrap:anywhere;word-break:break-all}
.am-task-meta{display:flex;flex-wrap:wrap;gap:4px 8px;margin-top:8px}
.am-task-time{margin-top:6px;color:var(--dsw-alias-label-tertiary);font-size:11.5px}
.am-mini{display:inline-flex;align-items:center;height:21px;padding:0 7px;border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;white-space:nowrap}
.am-mini[data-state="passed"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent);color:var(--dsw-alias-state-success-primary)}
.am-mini[data-state="failed"],.am-mini[data-state="exhausted"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);color:var(--dsw-alias-state-error-primary)}
.am-mini[data-state="running"]{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-primary)}
.am-mini-warn{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 15%,transparent);color:var(--dsw-alias-state-warn-primary)}
.am-pill{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:999px;font-size:11px;font-weight:600;white-space:nowrap;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.am-pill[data-status="running"]{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-primary)}
.am-pill[data-status="verifying"]{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-primary)}
.am-pill[data-status="waiting_approval"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 15%,transparent);color:var(--dsw-alias-state-warn-primary)}
.am-pill[data-status="completed"],.am-pill[data-status="passed"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent);color:var(--dsw-alias-state-success-primary)}
.am-pill[data-status="failed"],.am-pill[data-status="exhausted"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);color:var(--dsw-alias-state-error-primary)}
.am-pill[data-status="cancelled"]{color:var(--dsw-alias-label-tertiary)}
.am-detail{display:flex;flex-direction:column;gap:12px;min-width:0}
.am-card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:14px 16px;min-width:0}
.am-card-warn{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 42%,var(--dsw-alias-border-l1))}
.am-card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px}
.am-card-title{margin:0;font-size:14px;font-weight:600}
.am-detail-head{display:flex;flex-direction:column;gap:10px}
.am-detail-title-row{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap}
.am-detail-title-wrap{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.am-detail-title{margin:0;font-size:18px;line-height:1.3;font-weight:650;overflow-wrap:anywhere}
.am-detail-actions{margin-left:auto}
.am-detail-goal{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary);font-size:13px}
.am-meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px 14px;padding-top:10px;border-top:1px dashed var(--dsw-alias-border-l1);font-size:12px;color:var(--dsw-alias-label-secondary)}
.am-meta-grid>div{display:flex;flex-direction:column;gap:2px;min-width:0}
.am-meta-label{color:var(--dsw-alias-label-tertiary);font-size:11px;letter-spacing:.03em;text-transform:uppercase}
.am-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;word-break:break-all}
.am-hint{margin:6px 0 0;color:var(--dsw-alias-label-tertiary);font-size:12px}
.am-empty-inline{margin:4px 0 0;color:var(--dsw-alias-label-secondary);font-size:12.5px}
.am-empty{border:1px dashed var(--dsw-alias-border-l2);border-radius:12px;padding:40px 24px;text-align:center;color:var(--dsw-alias-label-secondary)}
.am-empty-title{font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary);margin-bottom:4px}
.am-loading{padding:32px 0;text-align:center;color:var(--dsw-alias-label-secondary);font-size:13px}
.am-note{margin-top:18px;color:var(--dsw-alias-label-tertiary);font-size:12px}
.am-empty-detail{padding:28px 20px}
.am-pre{margin:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;overflow:auto}
.am-verify-output{max-height:220px}
.am-kv-row{display:flex;flex-wrap:wrap;gap:4px 16px;color:var(--dsw-alias-label-secondary);font-size:12px;margin-bottom:10px}
.am-todos{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:7px}
.am-todo{display:flex;align-items:flex-start;gap:9px;font-size:13px}
.am-todo-mark{flex:none;width:16px;text-align:center;color:var(--dsw-alias-label-tertiary);line-height:1.5}
.am-todo[data-status="in_progress"] .am-todo-mark{color:var(--dsw-alias-brand-primary)}
.am-todo[data-status="completed"] .am-todo-mark{color:var(--dsw-alias-state-success-primary)}
.am-todo-text{flex:1;min-width:0;overflow-wrap:anywhere}
.am-todo[data-status="completed"] .am-todo-text{color:var(--dsw-alias-label-tertiary)}
.am-todo-state{flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.am-approvals{list-style:none;margin:8px 0 0;padding:0;display:flex;flex-direction:column;gap:8px}
.am-approval{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:9px 11px;background:var(--dsw-alias-bg-base)}
.am-approval-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.am-approval-time{color:var(--dsw-alias-label-tertiary);font-size:11.5px}
.am-approval-reason{margin:4px 0 8px;color:var(--dsw-alias-label-secondary);font-size:12.5px;overflow-wrap:anywhere}
.am-change-list{display:flex;flex-direction:column;gap:8px}
.am-change{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;overflow:hidden;background:var(--dsw-alias-bg-base)}
.am-change-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;width:100%;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:9px 11px;cursor:pointer}
.am-change-head:hover{background:var(--dsw-alias-bg-layer-2)}
.am-change-path{flex:1 1 160px;min-width:0;font-size:12.5px;font-weight:600;overflow-wrap:anywhere;word-break:break-all}
.am-change-status{font-size:11px;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.am-change-status[data-status="created"]{color:var(--dsw-alias-state-success-primary)}
.am-change-status[data-status="modified"]{color:var(--dsw-alias-brand-primary)}
.am-change-status[data-status="deleted"]{color:var(--dsw-alias-state-error-primary)}
.am-change-counts{font-size:11.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.am-diff{border-top:1px solid var(--dsw-alias-border-l1);max-height:360px;overflow:auto;padding:6px 0}
.am-diff-lines{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.5}
.am-diff-line{display:flex;gap:8px;padding:0 10px;white-space:pre-wrap;overflow-wrap:anywhere}
.am-diff-sign{flex:none;width:10px;color:var(--dsw-alias-label-tertiary);text-align:center}
.am-diff-text{flex:1;min-width:0}
.am-diff-add{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent);color:var(--dsw-alias-state-success-primary)}
.am-diff-del{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);color:var(--dsw-alias-state-error-primary)}
.am-confirm{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 10px;padding:9px 11px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font-size:12.5px}
.am-log{max-height:440px;overflow:auto;display:flex;flex-direction:column;gap:9px;padding-right:4px}
.am-log-item{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:8px 10px;background:var(--dsw-alias-bg-base);min-width:0}
.am-log-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:3px}
.am-log-kind{font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.am-log-time{margin-left:auto;font-size:11px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.am-log-status{font-size:10.5px;padding:1px 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.am-log-status[data-status="running"]{color:var(--dsw-alias-brand-primary)}
.am-log-status[data-status="error"],.am-log-status[data-status="rejected"]{color:var(--dsw-alias-state-error-primary)}
.am-log-status[data-status="done"],.am-log-status[data-status="allowed"]{color:var(--dsw-alias-state-success-primary)}
.am-log-status[data-status="pending"]{color:var(--dsw-alias-state-warn-primary)}
.am-log-line{margin-top:3px;font-size:12px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.am-log-label{color:var(--dsw-alias-label-tertiary)}
.am-log-line code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;overflow-wrap:anywhere;word-break:break-word}
.am-log-text{margin-top:3px;font-size:12.5px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}
.am-log-turn{font-size:11.5px;color:var(--dsw-alias-label-tertiary);text-align:center;padding:2px 0}
.am-profile-list{display:flex;flex-direction:column;gap:8px;margin-bottom:14px}
.am-profile-item{display:flex;align-items:center;gap:10px;flex-wrap:wrap;width:100%;text-align:left;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-base);color:inherit;font:inherit;padding:8px 10px;cursor:pointer}
.am-profile-item:hover{background:var(--dsw-alias-bg-layer-2)}
.am-profile-item[aria-pressed="true"]{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-brand-primary) 5%,var(--dsw-alias-bg-layer-1))}
.am-profile-name{font-weight:600;font-size:13px}
.am-profile-meta{color:var(--dsw-alias-label-tertiary);font-size:12px;overflow-wrap:anywhere;word-break:break-all}
.am-api-editor{border-top:1px dashed var(--dsw-alias-border-l1);padding-top:12px;margin-top:4px}
.am-api-editor-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.am-api-editor-title{margin:0;font-size:13px;font-weight:600}
.am-team{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:14px 16px;margin-bottom:14px}
.am-team-list{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.am-team-card{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;padding:10px 12px;background:var(--dsw-alias-bg-base);min-width:0}
.am-team-card[data-lead="true"]{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 35%,var(--dsw-alias-border-l1))}
.am-team-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.am-team-name{font-weight:600;font-size:13px}
.am-team-model{color:var(--dsw-alias-label-tertiary);font-size:12px}
.am-swarm-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:8px}
.am-swarm-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px;align-items:start}
@media (max-width:900px){.am-swarm-grid{grid-template-columns:minmax(0,1fr)}}
.am-swarm-col{display:flex;flex-direction:column;gap:12px;min-width:0}
.am-swarm-block{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2);padding:12px 14px;min-width:0}
.am-swarm-block-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
.am-swarm-block-head h4{margin:0;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.am-swarm-roles{display:flex;flex-direction:column;gap:8px}
.am-swarm-scope{display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin-top:6px}
.am-swarm-chip{display:inline-flex;align-items:center;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font-size:11.5px;padding:1px 6px;overflow-wrap:anywhere}
.am-swarm-chip[data-topic="blocker"],.am-swarm-chip[data-topic="failed"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 40%,var(--dsw-alias-border-l1));color:var(--dsw-alias-state-error-primary)}
.am-swarm-chip[data-topic="interface_change"],.am-swarm-chip[data-topic="dependency_ready"]{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 40%,var(--dsw-alias-border-l1));color:var(--dsw-alias-brand-primary)}
.am-swarm-filters{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px}
.am-swarm-filters label{font-size:12px;color:var(--dsw-alias-label-secondary)}
.am-swarm-select{width:auto;min-width:96px;max-width:160px;height:28px;padding:0 6px}
.am-swarm-board{max-height:360px;overflow:auto;display:flex;flex-direction:column;gap:8px;padding-right:4px}
.am-swarm-msg{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);padding:8px 10px}
.am-swarm-msg-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.am-swarm-msg-from{font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary)}
.am-swarm-msg-summary{margin:5px 0 0;font-size:12.5px;line-height:1.5;color:var(--dsw-alias-label-primary);white-space:pre-wrap;overflow-wrap:anywhere}
.am-swarm-msg-meta{margin-top:3px;font-size:11.5px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.am-swarm-report-list{display:flex;flex-direction:column;gap:5px;margin-top:8px}
.am-swarm-report-row{display:flex;flex-wrap:wrap;align-items:center;gap:5px}
.am-swarm-details{margin-top:8px}
.am-swarm-details summary{cursor:pointer;font-size:12.5px;color:var(--dsw-alias-label-secondary);margin-bottom:6px}
.am-swarm-pre{max-height:240px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
.am-team-actions{margin-left:auto;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.am-team-role{margin:6px 0 0;color:var(--dsw-alias-label-secondary);font-size:12.5px;white-space:pre-wrap;overflow-wrap:anywhere}
.am-team-output{margin:8px 0 0;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);font-size:12px;color:var(--dsw-alias-label-primary);white-space:pre-wrap;overflow-wrap:anywhere;max-height:160px;overflow:auto}
.am-team-output-label{display:block;font-size:10.5px;text-transform:uppercase;letter-spacing:.03em;color:var(--dsw-alias-label-tertiary);margin-bottom:3px}
.am-agent-form{border:1px solid var(--dsw-alias-border-l1);border-radius:10px;padding:10px 12px;margin-top:8px;background:var(--dsw-alias-bg-base);min-width:0}
.am-agent-form[data-lead="true"]{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 35%,var(--dsw-alias-border-l1))}
.am-agent-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px}
.am-agent-title{font-weight:600;font-size:12.5px;color:var(--dsw-alias-label-primary)}
.am-agent-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px 12px;margin-bottom:8px}
.am-agent-grid .am-field{margin-bottom:0}
.am-agent-form .am-textarea{min-height:64px}
.am-agent-form select.am-input{padding-right:26px}
.am-section-title{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:14px 0 0}
.am-section-title .am-label{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary)}
.am-profile-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.am-profile-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.am-radio-pill{display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);font-size:12.5px;color:var(--dsw-alias-label-primary);cursor:pointer}
.am-radio-pill:has(input:checked){border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,var(--dsw-alias-border-l1));background:color-mix(in srgb,var(--dsw-alias-brand-primary) 6%,var(--dsw-alias-bg-layer-1))}
.am-radio-pill input{accent-color:var(--dsw-alias-brand-primary);margin:0}
.am-deep-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px}
.am-deep-head .am-card-title{margin:0}
.am-deep-rounds{display:flex;flex-direction:column;gap:8px;margin-top:12px}
.am-deep-round{border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-base);overflow:hidden}
.am-deep-round-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:9px 11px;cursor:pointer;list-style:none}
.am-deep-round-head::-webkit-details-marker{display:none}
.am-deep-round-title{font-weight:600;font-size:12.5px}
.am-deep-round-body{padding:0 11px 11px;border-top:1px solid var(--dsw-alias-border-l1)}
.am-deep-block{margin-top:10px}
.am-deep-text{margin:5px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:12.5px;color:var(--dsw-alias-label-primary)}
.am-deep-findings{list-style:none;margin:6px 0 0;padding:0;display:flex;flex-direction:column;gap:6px}
.am-deep-findings li{display:flex;align-items:flex-start;gap:7px;flex-wrap:wrap;font-size:12.5px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.am-deep-sub{margin-top:10px}
.am-deep-sub summary{cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary);margin-bottom:6px}
.am-deep-evidence{max-height:260px}
.am-deep-report{margin-top:14px;padding-top:12px;border-top:1px dashed var(--dsw-alias-border-l1)}
.am-deep-report-title{margin:0 0 8px;font-size:13px;font-weight:600}
.am-deep-round .am-pre,.am-deep-report .am-pre{max-height:240px}
@media (max-width:900px){.am-grid{grid-template-columns:1fr}.am-page{padding-left:18px;padding-right:18px}.am-detail-actions{margin-left:0}}
@media (max-width:620px){.am-grid-2,.am-agent-grid{grid-template-columns:1fr}.am-title{font-size:21px}}
`

    function installStyles() {
      if (typeof document === 'undefined') return function () {}
      const existing = document.getElementById(STYLE_ID)
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing)
      const tag = document.createElement('style')
      tag.id = STYLE_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
      return function () {
        if (tag.parentNode) tag.parentNode.removeChild(tag)
      }
    }

    function serviceOf(ctx, name) {
      try {
        const viaGet = ctx && typeof ctx.get === 'function' ? ctx.get(name) : undefined
        if (viaGet !== null && viaGet !== undefined) return viaGet
      } catch {}
      try {
        const viaProperty = ctx ? ctx[name] : undefined
        if (viaProperty !== null && viaProperty !== undefined) return viaProperty
      } catch {}
      return null
    }

    function unwrap(result) {
      if (result && result.ok === true) return result.value
      const failure = result && result.error ? result.error : null
      const error = new Error(failure && failure.message ? failure.message : 'Request failed')
      error.code = failure && failure.code ? failure.code : 'INTERNAL'
      throw error
    }

    function createRpc(ctx) {
      return async function rpc(method, payload, signal) {
        const connection = serviceOf(ctx, 'connection')
        if (connection && connection.rpc && typeof connection.rpc.call === 'function') {
          return unwrap(await connection.rpc.call(CHANNEL, method, payload || {}, signal))
        }
        const rpcId = 'agent-manager-' + Date.now() + '-' + Math.random().toString(36).slice(2)
        const response = await fetch(CHANNEL + '/' + method, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'client-request', rpcId, method, payload: payload || {} }),
          signal,
        })
        if (!response.ok) throw new Error('HTTP ' + response.status)
        const body = await response.json()
        if (!body || body.type !== 'server-response') throw new Error('Bad response envelope')
        return unwrap(body.result)
      }
    }

    function formatTime(ms) {
      if (!ms) return ''
      const date = new Date(ms)
      if (Number.isNaN(date.getTime())) return ''
      const pad = value => String(value).padStart(2, '0')
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
        + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
    }

    function formatDuration(ms) {
      const value = Number(ms)
      if (!Number.isFinite(value) || value < 0) return ''
      if (value < 1000) return Math.round(value) + ' ms'
      if (value < 60000) return (value / 1000).toFixed(1) + ' s'
      return Math.floor(value / 60000) + 'm ' + Math.round((value % 60000) / 1000) + 's'
    }

    function formatTokens(value) {
      const number = Number(value)
      if (!Number.isFinite(number) || number <= 0) return '0'
      return Math.round(number).toLocaleString('en-US')
    }

    function deepDiveStageTone(stage) {
      if (stage === 'done') return 'completed'
      if (stage === 'circuit-broken' || stage === 'failed') return 'failed'
      if (stage === 'cancelled') return 'cancelled'
      if (stage === 'solving' || stage === 'criticizing' || stage === 'verifying' || stage === 'repairing') return 'running'
      return 'idle'
    }

    function localizedError(err, t) {
      const code = err && err.code ? String(err.code) : ''
      const message = err && err.message ? String(err.message) : ''
      if (code === 'NOT_FOUND') return t('error.notFound')
      if (code === 'UNAVAILABLE') return t('error.unavailable')
      if (code === 'CREATE_FAILED') return t('error.createFailed')
      if (code === 'START_FAILED') return t('error.startFailed')
      if (code === 'API_NOT_CONFIGURED') return t('error.apiNotConfigured')
      if (code === 'API_UNAVAILABLE') return t('error.apiUnavailable')
      if (code === 'API_MODEL_FAILED') return t('error.apiModelFailed')
      if (code === 'API_TEST_FAILED') return t('error.apiTestFailed')
      if (code === 'CONFLICT') {
        if (message.includes('API profile is used')) return t('error.apiProfileInUse')
        if (message.includes('deep-dive evaluation')) return t('error.deepDiveBusy')
        if (message.includes('swarm run') || message.includes('swarm evaluation')) return t('error.swarmBusy')
        if (message.includes('worker agents')) return t('error.workerBusy')
        if (message.includes('verification')) return t('error.verifyRunningConflict')
        if (message.includes('Cancel the task') || message.includes('remove it')) return t('error.cancelBeforeRemove')
        return t('error.conflict')
      }
      if (code === 'BAD_REQUEST') {
        if (message.includes('Task goal')) return t('error.goalRequired')
        if (message.includes('Working directory does not exist') || message.includes('not a directory')) return t('error.cwdMissing')
        if (message.includes('Working directory is required')) return t('error.cwdRequired')
        if (message.includes('verification command')) return t('notice.verifyRequired')
        if (message.includes('max_concurrency')) return t('swarm.invalidConcurrency')
        if (message.includes('No failed worker tracks')) return t('swarm.noFailedTracks')
        if (message.includes('Task not found')) return t('error.notFound')
        return t('error.badRequest')
      }
      if (code === 'INTERNAL') return t('error.generic')
      return message || t('error.generic')
    }

    function reasonLabel(reason, t) {
      const key = 'reason.' + String(reason || '')
      const value = t(key)
      return value === key ? String(reason || '') : value
    }

    function localizeTaskError(message, t) {
      const text = String(message || '')
      if (!text) return ''
      if (text === 'Cancelled by user' || text === 'Cancelled') return t('error.cancelled')
      if (text.startsWith('Verification failed after ')) return t('error.verifyExhausted')
      if (text.startsWith('Verification failed')) return t('error.verifyFailed')
      if (text.startsWith('Turn ended: ')) return t('error.turnEnded')
      if (text.startsWith('Turn aborted: ')) return t('error.turnAborted')
      if (text.startsWith('Could not start the task')) return t('error.startFailed')
      if (text.startsWith('Could not select the API model')) return t('error.apiModelFailed')
      if (text.startsWith('Could not resolve the API model')) return t('error.apiModelFailed')
      if (text.startsWith('Deep-dive circuit breaker') || text.startsWith('Deep-dive did not converge')) return t('error.deepDiveBreaker')
      if (text.startsWith('Deep-dive evaluation failed')) return t('error.deepDiveFailed')
      if (text.startsWith('Swarm plan invalid') || text.startsWith('Swarm failed') || text.startsWith('Swarm retry failed') || text.startsWith('Swarm global verification')) return t('error.swarmFailed')
      return text
    }

    function approvalLabel(status, t) {
      if (status === 'pending') return t('approval.pending')
      if (status === 'allowed' || status === 'allowed-once') return t('approval.allowed')
      if (status === 'rejected') return t('approval.rejected')
      if (status === 'cancelled') return t('approval.cancelled')
      if (status === 'unavailable') return t('approval.unavailable')
      return String(status || '')
    }

    function StatusPill(props) {
      const status = props.status || 'idle'
      const key = props.kind === 'verify' ? 'verify.state.' + status : 'status.' + status
      const label = props.t(key)
      return h('span', { className: 'am-pill', 'data-status': status }, label === key ? status : label)
    }

    function agentModelLabel(agent, t) {
      if (!agent) return t('detail.modelDefault')
      const provider = typeof agent.provider === 'string' ? agent.provider : ''
      const isApi = Boolean(agent.apiProfileId || provider.startsWith('agent-manager-api'))
      if (!isApi) return t('detail.modelDefault')
      const prefix = agent.apiProfileName || provider || 'API'
      return agent.model ? prefix + ' · ' + agent.model : prefix
    }

    function NavIcon(props) {
      const size = props && typeof props.size === 'number' ? props.size : 17
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
      },
        h('path', { d: 'M5 7.5h14M5 12h10M5 16.5h7' }),
        h('circle', { cx: 18.5, cy: 16.5, r: 1.6, fill: 'currentColor', stroke: 'none' })
      )
    }

    function TaskCard(props) {
      const task = props.task
      const t = props.t
      const counts = task.todoCounts || { total: 0, completed: 0 }
      const verifyLabel = task.verifyCommand
        ? t('verify.state.' + (task.verify.state || 'idle'))
        : t('task.verifyShort')
      return h('button', {
        type: 'button', className: 'am-task', 'data-selected': props.selected ? 'true' : 'false',
        'aria-current': props.selected ? 'true' : undefined,
        title: task.goal || task.title,
        onClick: function () { props.onSelect(task.taskId) },
      },
        h('div', { className: 'am-task-top' },
          h('span', { className: 'am-task-title' }, task.title || task.sessionId),
          h(StatusPill, { status: task.displayStatus, t: t }),
        ),
        h('div', { className: 'am-task-path', title: task.cwd }, task.cwd),
        h('div', { className: 'am-task-meta' },
          task.mode === 'deep-dive' && task.deepDive
            ? h('span', {
                className: 'am-mini',
                'data-state': task.deepDive.stage === 'done' ? 'passed' : (task.deepDive.stage === 'circuit-broken' || task.deepDive.stage === 'failed' ? 'failed' : 'running'),
              }, t('deepDive.badge') + ' · ' + (task.deepDive.round || 0) + '/' + (task.deepDive.max_rounds || 3))
            : null,
          task.mode === 'standard' && task.agentCount > 1 ? h('span', { className: 'am-mini' }, t('create.teamTitle') + ' · ' + task.agentCount) : null,
          task.mode === 'deep-dive' && task.deepDive ? h('span', { className: 'am-mini', 'data-state': task.deepDive.stage === 'done' ? 'passed' : (task.deepDive.stage === 'circuit-broken' || task.deepDive.stage === 'failed' ? 'failed' : 'idle') }, (function () {
            const key = 'deepDive.stage.' + (task.deepDive.stage || 'idle')
            const label = t(key)
            return label === key ? (task.deepDive.stage || 'idle') : label
          })()) : null,
          task.mode === 'swarm' && task.swarm ? h('span', {
            className: 'am-mini',
            'data-state': ['passed'].includes(task.swarm.stage) ? 'passed' : (['failed', 'partial_success'].includes(task.swarm.stage) ? 'failed' : 'running'),
          }, t('swarm.badge') + ' · ' + (task.swarm.done_workers || 0) + '/' + (task.swarm.worker_count || 0)) : null,
          task.mode === 'swarm' && task.swarm ? h('span', {
            className: 'am-mini',
            'data-state': ['passed'].includes(task.swarm.stage) ? 'passed' : (['failed', 'partial_success'].includes(task.swarm.stage) ? 'failed' : 'idle'),
          }, (function () {
            const key = 'swarm.stage.' + (task.swarm.stage || 'idle')
            const label = t(key)
            return label === key ? (task.swarm.stage || 'idle') : label
          })()) : null,
          counts.total > 0 ? h('span', { className: 'am-mini' }, counts.completed + '/' + counts.total + ' ' + t('todo.progress')) : null,
          task.pendingApprovals > 0 ? h('span', { className: 'am-mini am-mini-warn' }, t('section.approvals') + ' · ' + task.pendingApprovals) : null,
          task.changes > 0 ? h('span', { className: 'am-mini' }, t('section.changes') + ' · ' + task.changes) : null,
        ),
        h('div', { className: 'am-task-time' }, t('task.updated') + ' ' + formatTime(task.updatedAt)),
      )
    }

    function ApiSettingsPanel(props) {
      const t = props.t
      const api = props.api || {}
      const [baseURL, setBaseURL] = useState(api.baseURL || '')
      const [apiKey, setApiKey] = useState('')
      const [model, setModel] = useState(api.model || '')
      const [contextWindow, setContextWindow] = useState(String(api.contextWindow || 128000))
      const [maxTokens, setMaxTokens] = useState(String(api.maxTokens || 8192))
      const [models, setModels] = useState([])
      const [busy, setBusy] = useState(false)
      const [testing, setTesting] = useState(false)
      const [error, setError] = useState('')
      const [message, setMessage] = useState('')

      const configured = api.configured === true
      const providerRegistered = api.providerRegistered !== false
      const keyStatus = api.apiKeySource === 'stored'
        ? t('api.apiKeySaved') + (api.apiKeyHint ? ' ' + api.apiKeyHint : '')
        : api.apiKeySource === 'env' ? t('api.apiKeyEnv') : t('api.apiKeyNone')

      async function testConnection() {
        if (testing || busy) return
        setTesting(true)
        setError('')
        setMessage('')
        try {
          const result = await props.rpc('testApiConfig', {
            baseURL: baseURL.trim(),
            ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
            ...(model.trim() ? { model: model.trim() } : {}),
          })
          const list = result && Array.isArray(result.models) ? result.models : []
          setModels(list)
          if (list.length > 0) {
            setMessage(t('api.testOk') + ' ' + list.slice(0, 8).map(function (entry) { return entry.id }).join(', ') + (list.length > 8 ? ' …' : ''))
          } else {
            setMessage(t('api.testNoModels'))
          }
        } catch (err) {
          setError(t('error.apiTestFailed') + ' ' + (err && err.message ? err.message : ''))
        } finally {
          setTesting(false)
        }
      }

      async function save() {
        if (busy || testing) return
        const base = baseURL.trim()
        const modelText = model.trim()
        if (Boolean(base) !== Boolean(modelText)) {
          setError(t('api.urlRequired'))
          return
        }
        setBusy(true)
        setError('')
        setMessage('')
        const payload = {
          baseURL: base,
          model: modelText,
          contextWindow: Number(contextWindow),
          maxTokens: Number(maxTokens),
        }
        if (apiKey.trim()) payload.apiKey = apiKey.trim()
        try {
          const result = await props.rpc('setApiConfig', payload)
          setApiKey('')
          props.onSaved(result && result.api ? result.api : api)
          setMessage(t('api.saved'))
        } catch (err) {
          setError(localizedError(err, t))
        } finally {
          setBusy(false)
        }
      }

      async function clearKey() {
        if (busy || testing) return
        setBusy(true)
        setError('')
        setMessage('')
        try {
          const result = await props.rpc('setApiConfig', { clearApiKey: true })
          setApiKey('')
          props.onSaved(result && result.api ? result.api : api)
          setMessage(t('api.keyCleared'))
        } catch (err) {
          setError(localizedError(err, t))
        } finally {
          setBusy(false)
        }
      }

      const status = configured
        ? (providerRegistered ? t('api.status.configured') : t('api.status.unavailable'))
        : t('api.status.notConfigured')

      return h('section', { className: 'am-panel am-api-panel', 'aria-label': t('api.title') },
        h('div', { className: 'am-panel-head' },
          h('div', null,
            h('h2', { className: 'am-panel-title' }, t('api.title')),
            h('p', { className: 'am-panel-hint' }, t('api.hint')),
          ),
          h('div', { className: 'am-row' },
            h('span', { className: 'am-mini', 'data-state': configured && providerRegistered ? 'passed' : 'idle' }, status),
            h('button', { type: 'button', className: 'am-btn am-btn-small', onClick: props.onClose }, t('api.close')),
          ),
        ),
        error ? h('div', { className: 'am-banner am-banner-error', role: 'alert' }, error) : null,
        message ? h('div', { className: 'am-banner am-banner-ok', role: 'status' }, message) : null,
        h('div', { className: 'am-field' },
          h('label', { htmlFor: 'am-api-base' }, t('api.baseURL')),
          h('input', {
            id: 'am-api-base', className: 'am-input', type: 'url', spellCheck: false,
            placeholder: t('api.baseURLPlaceholder'), value: baseURL, disabled: busy || testing,
            onChange: function (event) { setBaseURL(event.target.value) },
          }),
        ),
        h('div', { className: 'am-grid-2' },
          h('div', { className: 'am-field' },
            h('label', { htmlFor: 'am-api-key' }, t('api.apiKey')),
            h('input', {
              id: 'am-api-key', className: 'am-input', type: 'password', autoComplete: 'off',
              placeholder: api.hasApiKey ? t('api.apiKeyPlaceholder') : t('api.apiKeyPlaceholderEmpty'),
              value: apiKey, disabled: busy || testing,
              onChange: function (event) { setApiKey(event.target.value) },
            }),
            h('div', { className: 'am-row', style: { gap: '6px', marginTop: '2px' } },
              h('span', { className: 'am-hint', style: { margin: 0 } }, keyStatus),
              api.apiKeySource === 'stored'
                ? h('button', { type: 'button', className: 'am-linkbtn', disabled: busy || testing, onClick: clearKey }, t('api.clearKey'))
                : null,
            ),
          ),
          h('div', { className: 'am-field' },
            h('label', { htmlFor: 'am-api-model' }, t('api.model')),
            h('input', {
              id: 'am-api-model', className: 'am-input', type: 'text', list: 'am-api-models',
              placeholder: t('api.modelPlaceholder'), value: model, disabled: busy || testing,
              onChange: function (event) { setModel(event.target.value) },
            }),
          ),
        ),
        h('div', { className: 'am-grid-2' },
          h('div', { className: 'am-field' },
            h('label', { htmlFor: 'am-api-context' }, t('api.contextWindow')),
            h('input', {
              id: 'am-api-context', className: 'am-input', type: 'number', min: 1024, step: 1024,
              value: contextWindow, disabled: busy || testing,
              onChange: function (event) { setContextWindow(event.target.value) },
            }),
          ),
          h('div', { className: 'am-field' },
            h('label', { htmlFor: 'am-api-maxtokens' }, t('api.maxTokens')),
            h('input', {
              id: 'am-api-maxtokens', className: 'am-input', type: 'number', min: 1, step: 256,
              value: maxTokens, disabled: busy || testing,
              onChange: function (event) { setMaxTokens(event.target.value) },
            }),
          ),
        ),
        h('datalist', { id: 'am-api-models' }, models.map(function (entry) {
          return h('option', { key: entry.id, value: entry.id }, entry.name || entry.id)
        })),
        h('p', { className: 'am-hint' }, t('api.storageHint')),
        h('div', { className: 'am-form-actions' },
          h('button', { type: 'button', className: 'am-btn', disabled: busy || testing, onClick: testConnection }, testing ? t('api.testing') : t('api.test')),
          h('button', { type: 'button', className: 'am-btn am-btn-primary', disabled: busy || testing, onClick: save }, busy ? t('api.saving') : t('api.save')),
        ),
      )
    }

    function ApiProfilesPanel(props) {
      const t = props.t
      const profiles = Array.isArray(props.apis) ? props.apis : []
      const first = profiles[0] || null
      const [editingId, setEditingId] = useState(first ? first.id : '')
      const [name, setName] = useState(first ? first.name : '')
      const [baseURL, setBaseURL] = useState(first ? first.baseURL : '')
      const [apiKey, setApiKey] = useState('')
      const [model, setModel] = useState(first ? first.model : '')
      const [contextWindow, setContextWindow] = useState(String(first ? first.contextWindow : 128000))
      const [maxTokens, setMaxTokens] = useState(String(first ? first.maxTokens : 8192))
      const [models, setModels] = useState([])
      const [busy, setBusy] = useState(false)
      const [testing, setTesting] = useState(false)
      const [error, setError] = useState('')
      const [message, setMessage] = useState('')
      const [confirmDelete, setConfirmDelete] = useState(false)

      const current = editingId ? profiles.find(function (profile) { return profile.id === editingId }) || null : null
      const keyStatus = current
        ? (current.apiKeySource === 'stored'
            ? t('api.apiKeySaved') + (current.apiKeyHint ? ' ' + current.apiKeyHint : '')
            : current.apiKeySource === 'env' ? t('api.apiKeyEnv') : t('api.apiKeyNone'))
        : ''

      function loadProfile(profile) {
        setEditingId(profile ? profile.id : '')
        setName(profile ? profile.name : '')
        setBaseURL(profile ? profile.baseURL : '')
        setModel(profile ? profile.model : '')
        setContextWindow(String(profile ? profile.contextWindow : 128000))
        setMaxTokens(String(profile ? profile.maxTokens : 8192))
        setApiKey('')
        setModels([])
        setConfirmDelete(false)
        setError('')
        setMessage('')
      }

      function newProfile() {
        loadProfile(null)
      }

      async function testConnection() {
        if (testing || busy) return
        setTesting(true)
        setError('')
        setMessage('')
        try {
          const payload = {
            baseURL: baseURL.trim(),
            contextWindow: Number(contextWindow),
            maxTokens: Number(maxTokens),
          }
          if (editingId) payload.id = editingId
          if (apiKey.trim()) payload.apiKey = apiKey.trim()
          if (model.trim()) payload.model = model.trim()
          const result = await props.rpc('testApiConfig', payload)
          const list = result && Array.isArray(result.models) ? result.models : []
          setModels(list)
          if (list.length > 0) {
            setMessage(t('api.testOk') + ' ' + list.slice(0, 8).map(function (entry) { return entry.id }).join(', ') + (list.length > 8 ? ' …' : ''))
          } else {
            setMessage(t('api.testNoModels'))
          }
        } catch (err) {
          setError(t('error.apiTestFailed') + ' ' + (err && err.message ? err.message : ''))
        } finally {
          setTesting(false)
        }
      }

      async function save() {
        if (busy || testing) return
        if (!baseURL.trim() || !model.trim()) {
          setError(t('api.fieldsRequired'))
          return
        }
        setBusy(true)
        setError('')
        setMessage('')
        setConfirmDelete(false)
        const payload = {
          ...(editingId ? { id: editingId } : {}),
          name: name.trim(),
          baseURL: baseURL.trim(),
          model: model.trim(),
          contextWindow: Number(contextWindow),
          maxTokens: Number(maxTokens),
        }
        if (apiKey.trim()) payload.apiKey = apiKey.trim()
        try {
          const result = await props.rpc('saveApiProfile', payload)
          const saved = result && result.profile ? result.profile : null
          if (saved) {
            setEditingId(saved.id)
            setName(saved.name)
            setBaseURL(saved.baseURL)
            setModel(saved.model)
            setContextWindow(String(saved.contextWindow))
            setMaxTokens(String(saved.maxTokens))
          }
          setApiKey('')
          setModels([])
          if (result && Array.isArray(result.apis) && props.onChanged) props.onChanged(result.apis)
          setMessage(t('api.updated'))
        } catch (err) {
          setError(localizedError(err, t))
        } finally {
          setBusy(false)
        }
      }

      async function removeProfile() {
        if (busy || testing || !editingId) return
        setBusy(true)
        setError('')
        setMessage('')
        try {
          const result = await props.rpc('deleteApiProfile', { id: editingId })
          const remaining = result && Array.isArray(result.apis) ? result.apis : []
          if (props.onChanged) props.onChanged(remaining)
          const next = remaining[0] || null
          loadProfile(next)
          setMessage(t('api.deleted'))
        } catch (err) {
          setConfirmDelete(false)
          setError(localizedError(err, t))
        } finally {
          setBusy(false)
        }
      }

      async function clearKey() {
        if (busy || testing || !editingId) return
        setBusy(true)
        setError('')
        setMessage('')
        try {
          const result = await props.rpc('saveApiProfile', { id: editingId, clearApiKey: true })
          setApiKey('')
          if (result && Array.isArray(result.apis) && props.onChanged) props.onChanged(result.apis)
          setMessage(t('api.keyCleared'))
        } catch (err) {
          setError(localizedError(err, t))
        } finally {
          setBusy(false)
        }
      }

      return h('section', { className: 'am-panel am-api-panel', 'aria-label': t('api.title') },
        h('div', { className: 'am-panel-head' },
          h('div', null,
            h('h2', { className: 'am-panel-title' }, t('api.title')),
            h('p', { className: 'am-panel-hint' }, t('api.hint')),
          ),
          h('div', { className: 'am-row' },
            h('button', { type: 'button', className: 'am-btn am-btn-small', onClick: props.onClose }, t('api.close')),
          ),
        ),
        props.apiAdapterRegistered === false ? h('div', { className: 'am-banner am-banner-error', role: 'alert' }, t('api.providerUnavailable')) : null,
        profiles.length === 0
          ? h('p', { className: 'am-empty-inline' }, t('api.empty'))
          : h('div', { className: 'am-profile-list' }, profiles.map(function (profile) {
              return h('button', {
                key: profile.id,
                type: 'button',
                className: 'am-profile-item',
                'aria-pressed': profile.id === editingId ? 'true' : 'false',
                onClick: function () { loadProfile(profile) },
              },
                h('span', { className: 'am-profile-name' }, profile.name),
                h('span', { className: 'am-profile-meta' }, profile.model + ' · ' + profile.baseURL),
                h('span', { className: 'am-mini', 'data-state': profile.configured ? 'passed' : 'idle' },
                  profile.configured ? t('api.status.configured') : t('api.status.notConfigured')),
              )
            })),
        h('div', { className: 'am-api-editor' },
          h('div', { className: 'am-api-editor-head' },
            h('h3', { className: 'am-api-editor-title' }, editingId ? t('api.editorEdit') : t('api.editorNew')),
            h('button', { type: 'button', className: 'am-linkbtn', onClick: newProfile, disabled: busy || testing }, t('api.add')),
          ),
          error ? h('div', { className: 'am-banner am-banner-error', role: 'alert' }, error) : null,
          message ? h('div', { className: 'am-banner am-banner-ok', role: 'status' }, message) : null,
          h('div', { className: 'am-field' },
            h('label', { htmlFor: 'am-api-name' }, t('api.name')),
            h('input', {
              id: 'am-api-name', className: 'am-input', type: 'text',
              placeholder: t('api.namePlaceholder'), value: name, disabled: busy || testing,
              onChange: function (event) { setName(event.target.value) },
            }),
          ),
          h('div', { className: 'am-field' },
            h('label', { htmlFor: 'am-api-base' }, t('api.baseURL')),
            h('input', {
              id: 'am-api-base', className: 'am-input', type: 'url', spellCheck: false,
              placeholder: t('api.baseURLPlaceholder'), value: baseURL, disabled: busy || testing,
              onChange: function (event) { setBaseURL(event.target.value) },
            }),
          ),
          h('div', { className: 'am-grid-2' },
            h('div', { className: 'am-field' },
              h('label', { htmlFor: 'am-api-key' }, t('api.apiKey')),
              h('input', {
                id: 'am-api-key', className: 'am-input', type: 'password', autoComplete: 'off',
                placeholder: current && current.hasApiKey ? t('api.apiKeyPlaceholder') : t('api.apiKeyPlaceholderEmpty'),
                value: apiKey, disabled: busy || testing,
                onChange: function (event) { setApiKey(event.target.value) },
              }),
              current ? h('div', { className: 'am-row', style: { gap: '6px', marginTop: '2px' } },
                h('span', { className: 'am-hint', style: { margin: 0 } }, keyStatus),
                current.apiKeySource === 'stored'
                  ? h('button', { type: 'button', className: 'am-linkbtn', disabled: busy || testing, onClick: clearKey }, t('api.clearKey'))
                  : null,
              ) : null,
            ),
            h('div', { className: 'am-field' },
              h('label', { htmlFor: 'am-api-model' }, t('api.model')),
              h('input', {
                id: 'am-api-model', className: 'am-input', type: 'text', list: 'am-api-models',
                placeholder: t('api.modelPlaceholder'), value: model, disabled: busy || testing,
                onChange: function (event) { setModel(event.target.value) },
              }),
            ),
          ),
          h('div', { className: 'am-grid-2' },
            h('div', { className: 'am-field' },
              h('label', { htmlFor: 'am-api-context' }, t('api.contextWindow')),
              h('input', {
                id: 'am-api-context', className: 'am-input', type: 'number', min: 1024, step: 1024,
                value: contextWindow, disabled: busy || testing,
                onChange: function (event) { setContextWindow(event.target.value) },
              }),
            ),
            h('div', { className: 'am-field' },
              h('label', { htmlFor: 'am-api-maxtokens' }, t('api.maxTokens')),
              h('input', {
                id: 'am-api-maxtokens', className: 'am-input', type: 'number', min: 1, step: 256,
                value: maxTokens, disabled: busy || testing,
                onChange: function (event) { setMaxTokens(event.target.value) },
              }),
            ),
          ),
          h('datalist', { id: 'am-api-models' }, models.map(function (entry) {
            return h('option', { key: entry.id, value: entry.id }, entry.name || entry.id)
          })),
          h('p', { className: 'am-hint' }, t('api.storageHint')),
          confirmDelete ? h('div', { className: 'am-confirm', role: 'group', 'aria-live': 'polite' },
            h('span', null, t('api.deleteConfirm')),
            h('button', { type: 'button', className: 'am-btn am-btn-small am-btn-danger', disabled: busy, autoFocus: true, onClick: removeProfile }, t('api.confirmDelete')),
            h('button', { type: 'button', className: 'am-btn am-btn-small', disabled: busy, onClick: function () { setConfirmDelete(false) } }, t('api.cancel')),
          ) : null,
          h('div', { className: 'am-form-actions' },
            editingId ? h('button', { type: 'button', className: 'am-btn am-btn-danger', disabled: busy || testing, onClick: function () { setConfirmDelete(true) } }, t('api.delete')) : null,
            h('button', { type: 'button', className: 'am-btn', disabled: busy || testing, onClick: testConnection }, testing ? t('api.testing') : t('api.test')),
            h('button', { type: 'button', className: 'am-btn am-btn-primary', disabled: busy || testing, onClick: save }, busy ? t('api.saving') : t('api.saveProfile')),
          ),
        ),
      )
    }

    function CreateTaskForm(props) {
      const t = props.t
      const profiles = Array.isArray(props.apis) ? props.apis : []
      const [goal, setGoal] = useState('')
      const [cwd, setCwd] = useState(props.config && props.config.defaultCwd ? props.config.defaultCwd : '')
      const [verify, setVerify] = useState('')
      const [auto, setAuto] = useState(true)
      const [agents, setAgents] = useState(function () {
        return [{ preset: 'lead', role: t('agent.role.lead'), apiProfileId: '' }]
      })
      const [mode, setMode] = useState('standard')
      const [repro, setRepro] = useState('')
      const [maxRounds, setMaxRounds] = useState(String(props.config && props.config.deepDiveMaxRounds ? props.config.deepDiveMaxRounds : 3))
      const [maxConcurrency, setMaxConcurrency] = useState(String(props.config && props.config.swarmMaxConcurrency ? props.config.swarmMaxConcurrency : 3))
      const [useWorktree, setUseWorktree] = useState(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const goalRef = useRef(null)
      const workerPresetIds = ['researcher', 'engineer', 'reviewer', 'tester', 'architect', 'writer', 'custom']
      const deepDiveRoleNames = ['solver', 'critic', 'verifier']
      const swarmRoleNames = ['coordinator', 'worker', 'verifier']
      const activeRoleNames = mode === 'deep-dive' ? deepDiveRoleNames : swarmRoleNames
      const rolePrefix = mode === 'deep-dive' ? 'deepDive' : 'swarm'

      useEffect(function () {
        if (goalRef.current && typeof goalRef.current.focus === 'function') goalRef.current.focus()
      }, [])

      function updateAgent(index, patch) {
        setAgents(function (previous) {
          return previous.map(function (agent, i) {
            return i === index ? { ...agent, ...patch } : agent
          })
        })
      }

      function choosePreset(index, preset) {
        if (preset === 'custom') {
          updateAgent(index, { preset: preset })
          return
        }
        updateAgent(index, { preset: preset, role: t('agent.role.' + preset) })
      }

      function addAgent() {
        if (agents.length >= 8) return
        setAgents(function (previous) {
          if (previous.length >= 8) return previous
          return [...previous, { preset: 'engineer', role: t('agent.role.engineer'), apiProfileId: '' }]
        })
      }

      function removeAgent(index) {
        if (index === 0) return
        setAgents(function (previous) {
          return previous.filter(function (_, i) { return i !== index })
        })
      }

      function defaultDeepDiveAgents() {
        const preferred = profiles.find(function (profile) { return profile && profile.configured === true })
        const profileId = preferred ? preferred.id : ''
        return deepDiveRoleNames.map(function (name) {
          return { preset: name, role: t('deepDive.role.' + name), apiProfileId: profileId }
        })
      }

      function defaultSwarmAgents() {
        const preferred = profiles.find(function (profile) { return profile && profile.configured === true })
        const profileId = preferred ? preferred.id : ''
        return swarmRoleNames.map(function (name) {
          return { preset: name, role: t('swarm.role.' + name), apiProfileId: profileId }
        })
      }

      function switchMode(nextMode) {
        if (busy || nextMode === mode) return
        setMode(nextMode)
        setError('')
        if (nextMode === 'deep-dive') setAgents(defaultDeepDiveAgents())
        else if (nextMode === 'swarm') setAgents(defaultSwarmAgents())
        else setAgents([{ preset: 'lead', role: t('agent.role.lead'), apiProfileId: '' }])
      }

      async function submit(event) {
        if (event && event.preventDefault) event.preventDefault()
        if (busy) return
        const goalText = goal.trim()
        const cwdText = cwd.trim()
        if (!goalText || !cwdText) {
          setError(t('create.required'))
          return
        }
        if (mode === 'deep-dive') {
          const roundsNumber = Number(maxRounds)
          if (!Number.isInteger(roundsNumber) || roundsNumber < 1 || roundsNumber > 10) {
            setError(t('deepDive.invalidRounds'))
            return
          }
        }
        if (mode === 'swarm') {
          const concurrencyNumber = Number(maxConcurrency)
          if (!Number.isInteger(concurrencyNumber) || concurrencyNumber < 1 || concurrencyNumber > 10) {
            setError(t('swarm.invalidConcurrency'))
            return
          }
        }
        setBusy(true)
        setError('')
        const payload = {
          goal: goalText,
          cwd: cwdText,
          verifyCommand: verify.trim(),
          autoVerify: auto,
          agents: agents.map(function (agent) {
            return { role: (agent.role || '').trim(), apiProfileId: agent.apiProfileId || null }
          }),
        }
        if (mode === 'deep-dive') {
          payload.mode = 'deep-dive'
          payload.repro = repro.trim()
          payload.maxRounds = Number(maxRounds)
          payload.autoVerify = true
        }
        if (mode === 'swarm') {
          payload.mode = 'swarm'
          payload.maxConcurrency = Number(maxConcurrency)
          payload.useWorktree = useWorktree === true
          payload.autoVerify = true
        }
        try {
          await props.onCreate(payload)
        } catch (err) {
          setError(localizedError(err, t))
          setBusy(false)
        }
      }

      return h('form', { className: 'am-panel am-create', onSubmit: submit },
        h('div', { className: 'am-panel-head' },
          h('div', null,
            h('h2', { className: 'am-panel-title' }, t('create.title')),
            h('p', { className: 'am-panel-hint' }, t('create.hint')),
          ),
        ),
        error ? h('div', { className: 'am-banner am-banner-error', role: 'alert' }, error) : null,
        h('div', { className: 'am-field' },
          h('span', { className: 'am-label', id: 'am-mode-label' }, t('deepDive.mode')),
          h('div', { className: 'am-row', role: 'radiogroup', 'aria-labelledby': 'am-mode-label' },
            h('label', { className: 'am-radio-pill' },
              h('input', {
                type: 'radio', name: 'am-task-mode', checked: mode === 'standard', disabled: busy,
                onChange: function () { switchMode('standard') },
              }),
              h('span', null, t('deepDive.standard')),
            ),
            h('label', { className: 'am-radio-pill' },
              h('input', {
                type: 'radio', name: 'am-task-mode', checked: mode === 'deep-dive', disabled: busy,
                onChange: function () { switchMode('deep-dive') },
              }),
              h('span', null, t('deepDive.deep')),
            ),
            h('label', { className: 'am-radio-pill' },
              h('input', {
                type: 'radio', name: 'am-task-mode', checked: mode === 'swarm', disabled: busy,
                onChange: function () { switchMode('swarm') },
              }),
              h('span', null, t('swarm.modeLabel')),
            ),
          ),
          mode === 'deep-dive' ? h('p', { className: 'am-hint' }, t('deepDive.hint')) : null,
          mode === 'swarm' ? h('p', { className: 'am-hint' }, t('swarm.hint')) : null,
        ),
        h('div', { className: 'am-field' },
          h('label', { htmlFor: 'am-create-goal' }, mode === 'deep-dive' ? t('deepDive.problem') : (mode === 'swarm' ? t('swarm.goal') : t('create.goal'))),
          h('textarea', {
            id: 'am-create-goal', ref: goalRef, className: 'am-textarea', rows: mode === 'deep-dive' ? 4 : (mode === 'swarm' ? 4 : 3),
            placeholder: mode === 'deep-dive' ? t('deepDive.problemPlaceholder') : (mode === 'swarm' ? t('swarm.goalPlaceholder') : t('create.goalPlaceholder')),
            value: goal, disabled: busy,
            onChange: function (event) { setGoal(event.target.value) },
          }),
        ),
        mode === 'deep-dive' ? h('div', { className: 'am-field' },
          h('label', { htmlFor: 'am-create-repro' }, t('deepDive.repro')),
          h('textarea', {
            id: 'am-create-repro', className: 'am-textarea', rows: 3,
            placeholder: t('deepDive.reproPlaceholder'), value: repro, disabled: busy,
            onChange: function (event) { setRepro(event.target.value) },
          }),
        ) : null,
        h('div', { className: 'am-grid-2' },
          h('div', { className: 'am-field', style: { marginBottom: 0 } },
            h('label', { htmlFor: 'am-create-cwd' }, t('create.cwd')),
            h('input', {
              id: 'am-create-cwd', className: 'am-input', type: 'text', placeholder: t('create.cwdPlaceholder'),
              value: cwd, disabled: busy,
              onChange: function (event) { setCwd(event.target.value) },
            }),
          ),
          h('div', { className: 'am-field', style: { marginBottom: 0 } },
            h('label', { htmlFor: 'am-create-verify' }, mode === 'deep-dive' ? t('deepDive.verifyLabel') : (mode === 'swarm' ? t('swarm.verifyLabel') : t('create.verify'))),
            h('input', {
              id: 'am-create-verify', className: 'am-input', type: 'text', placeholder: t('create.verifyPlaceholder'),
              value: verify, disabled: busy,
              onChange: function (event) { setVerify(event.target.value) },
            }),
          ),
        ),
        h('div', { style: { height: '4px' } }),
        mode !== 'standard' ? h('div', null,
          h('div', { className: 'am-section-title' },
            h('span', { className: 'am-label', id: 'am-mode-team-label' }, t(rolePrefix + '.teamTitle')),
            h('span', { className: 'am-hint', style: { margin: 0 } }, mode === 'deep-dive' ? 'Solver → Critic → Verifier' : 'Coordinator → Workers → Verifier'),
          ),
          h('p', { className: 'am-hint' }, t(rolePrefix + '.teamHint')),
          h('div', { role: 'group', 'aria-labelledby': 'am-mode-team-label' }, agents.map(function (agent, index) {
            const roleName = activeRoleNames[index] || activeRoleNames[0]
            const roleId = 'am-' + rolePrefix + '-role-' + index
            const modelId = 'am-' + rolePrefix + '-model-' + index
            const modelKey = agent.apiProfileId
              ? (function () {
                  const profile = profiles.find(function (item) { return item.id === agent.apiProfileId })
                  return profile ? profile.name : t('detail.modelDefault')
                })()
              : t('detail.modelDefault')
            return h('div', { key: roleName, className: 'am-agent-form', 'data-lead': index === 0 ? 'true' : 'false' },
              h('div', { className: 'am-agent-head' },
                h('span', { className: 'am-agent-title' }, t(rolePrefix + '.roles.' + roleName) + ' · ' + modelKey),
              ),
              h('div', { className: 'am-field' },
                h('label', { htmlFor: modelId }, t('agent.modelLabel')),
                h('select', {
                  id: modelId, className: 'am-input', value: agent.apiProfileId, disabled: busy,
                  onChange: function (event) { updateAgent(index, { apiProfileId: event.target.value }) },
                },
                  h('option', { value: '' }, t('detail.modelDefault')),
                  profiles.map(function (profile) {
                    return h('option', {
                      key: profile.id, value: profile.id, disabled: profile.configured !== true,
                    }, profile.name + ' · ' + profile.model)
                  }),
                ),
              ),
              h('div', { className: 'am-field' },
                h('label', { htmlFor: roleId }, t('agent.roleLabel')),
                h('textarea', {
                  id: roleId, className: 'am-textarea', rows: index === 0 ? 3 : 4,
                  placeholder: t('agent.rolePlaceholder'), value: agent.role, disabled: busy,
                  onChange: function (event) { updateAgent(index, { role: event.target.value, preset: 'custom' }) },
                }),
              ),
            )
          })),
          mode === 'deep-dive' ? h('div', { className: 'am-field', style: { marginTop: '8px' } },
            h('label', { htmlFor: 'am-create-max-rounds' }, t('deepDive.maxRounds')),
            h('input', {
              id: 'am-create-max-rounds', className: 'am-input', type: 'number', min: 1, max: 10, step: 1,
              value: maxRounds, disabled: busy,
              onChange: function (event) { setMaxRounds(event.target.value) },
            }),
            h('p', { className: 'am-hint' }, t('deepDive.maxRoundsHint')),
          ) : null,
          mode === 'swarm' ? h('div', null,
            h('div', { className: 'am-grid-2' },
              h('div', { className: 'am-field' },
                h('label', { htmlFor: 'am-create-max-concurrency' }, t('swarm.maxConcurrency')),
                h('input', {
                  id: 'am-create-max-concurrency', className: 'am-input', type: 'number', min: 1, max: 10, step: 1,
                  value: maxConcurrency, disabled: busy,
                  onChange: function (event) { setMaxConcurrency(event.target.value) },
                }),
                h('p', { className: 'am-hint' }, t('swarm.maxConcurrencyHint')),
              ),
              h('div', { className: 'am-field' },
                h('span', { className: 'am-label' }, t('swarm.isolation')),
                h('label', { className: 'am-checkrow' },
                  h('input', {
                    type: 'checkbox', checked: useWorktree, disabled: busy,
                    onChange: function (event) { setUseWorktree(event.target.checked) },
                  }),
                  h('span', null, t('swarm.useWorktree')),
                ),
                h('p', { className: 'am-hint' }, t('swarm.useWorktreeHint')),
              ),
            ),
            h('p', { className: 'am-hint' }, t('swarm.isolationHint')),
          ) : null,
        ) : null,
        mode === 'standard' ? h('div', { className: 'am-section-title' },
          h('span', { className: 'am-label', id: 'am-team-label' }, t('create.teamTitle')),
          h('span', { className: 'am-hint', style: { margin: 0 } }, agents.length + ' ' + t('create.teamCount') + ' · ' + t('create.agentLimit')),
        ) : null,
        mode === 'standard' ? h('p', { className: 'am-hint' }, t('create.teamHint')) : null,
        mode === 'standard' ? h('div', { role: 'group', 'aria-labelledby': 'am-team-label' }, agents.map(function (agent, index) {
          const isLead = index === 0
          const presetOptions = isLead ? ['lead', ...workerPresetIds] : workerPresetIds
          const roleId = 'am-agent-role-' + index
          const presetId = 'am-agent-preset-' + index
          const modelId = 'am-agent-model-' + index
          return h('div', { key: index, className: 'am-agent-form', 'data-lead': isLead ? 'true' : 'false' },
            h('div', { className: 'am-agent-head' },
              h('span', { className: 'am-agent-title' },
                (isLead ? t('agent.lead') : t('agent.worker') + ' ' + index)
                + ' · ' + (agent.apiProfileId
                  ? (function () {
                      const profile = profiles.find(function (item) { return item.id === agent.apiProfileId })
                      return profile ? profile.name : t('detail.modelDefault')
                    })()
                  : t('detail.modelDefault'))),
              isLead ? null : h('button', {
                type: 'button', className: 'am-linkbtn', disabled: busy,
                onClick: function () { removeAgent(index) },
              }, t('create.removeAgent')),
            ),
            h('div', { className: 'am-agent-grid' },
              h('div', { className: 'am-field' },
                h('label', { htmlFor: presetId }, t('agent.presetLabel')),
                h('select', {
                  id: presetId, className: 'am-input', value: agent.preset, disabled: busy,
                  onChange: function (event) { choosePreset(index, event.target.value) },
                }, presetOptions.map(function (id) {
                  return h('option', { key: id, value: id }, t('agent.preset.' + id))
                })),
              ),
              h('div', { className: 'am-field' },
                h('label', { htmlFor: modelId }, t('agent.modelLabel')),
                h('select', {
                  id: modelId, className: 'am-input', value: agent.apiProfileId, disabled: busy,
                  onChange: function (event) { updateAgent(index, { apiProfileId: event.target.value }) },
                },
                  h('option', { value: '' }, t('detail.modelDefault')),
                  profiles.map(function (profile) {
                    return h('option', {
                      key: profile.id, value: profile.id, disabled: profile.configured !== true,
                    }, profile.name + ' · ' + profile.model)
                  }),
                ),
              ),
            ),
            h('div', { className: 'am-field' },
              h('label', { htmlFor: roleId }, t('agent.roleLabel')),
              h('textarea', {
                id: roleId, className: 'am-textarea', rows: isLead ? 2 : 3,
                placeholder: t('agent.rolePlaceholder'), value: agent.role, disabled: busy,
                onChange: function (event) { updateAgent(index, { role: event.target.value, preset: 'custom' }) },
              }),
            ),
          )
        })) : null,
        mode === 'standard' ? h('div', { className: 'am-row', style: { margin: '8px 0 12px' } },
          h('button', {
            type: 'button', className: 'am-btn am-btn-small',
            disabled: busy || agents.length >= 8, onClick: addAgent,
          }, t('create.addAgent') + ' (' + agents.length + '/8)'),
        ) : null,
        mode === 'standard' ? h('label', { className: 'am-checkrow' },
          h('input', {
            type: 'checkbox', checked: auto, disabled: busy,
            onChange: function (event) { setAuto(event.target.checked) },
          }),
          h('span', null, t('create.autoVerify')),
        ) : null,
        h('div', { className: 'am-form-actions' },
          h('button', { type: 'button', className: 'am-btn', disabled: busy, onClick: props.onCancel }, t('create.cancel')),
          h('button', { type: 'submit', className: 'am-btn am-btn-primary', disabled: busy }, busy ? t('create.starting') : t('create.start')),
        ),
      )
    }

    function VerifySection(props) {
      const { task, detail, t } = props
      const verify = (detail && detail.verify) || task.verify || {}
      const [command, setCommand] = useState(task.verifyCommand || '')
      const [auto, setAuto] = useState(task.autoVerify !== false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const maxAttempts = verify.maxAttempts || task.maxAttempts || 3
      const attempts = verify.attempts || 0
      const isDeepDive = task.mode === 'deep-dive'
      const isSwarm = task.mode === 'swarm'
      const isManaged = isDeepDive || isSwarm

      async function save() {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          await props.rpc('setVerify', { taskId: task.taskId, verifyCommand: command.trim(), autoVerify: auto })
          props.showNotice(t('notice.saved'))
          await props.onChanged()
        } catch (err) {
          setError(localizedError(err, t))
        } finally {
          setBusy(false)
        }
      }

      async function runNow() {
        if (busy) return
        if (!command.trim()) {
          setError(t('notice.verifyRequired'))
          return
        }
        setBusy(true)
        setError('')
        try {
          if (command.trim() !== (task.verifyCommand || '').trim() || auto !== (task.autoVerify !== false)) {
            await props.rpc('setVerify', { taskId: task.taskId, verifyCommand: command.trim(), autoVerify: auto })
          }
          const result = await props.rpc('runVerify', { taskId: task.taskId })
          props.showNotice(result && result.completed === true
            ? t('notice.verifyFinished')
            : (result && result.started === false ? t('notice.verifyRunning') : t('notice.verifyStarted')))
          await props.onChanged()
        } catch (err) {
          setError(localizedError(err, t))
        } finally {
          setBusy(false)
        }
      }

      return h('section', { className: 'am-card' },
        h('div', { className: 'am-card-head' },
          h('h3', { className: 'am-card-title' }, t('section.verify')),
          h(StatusPill, { status: verify.state || 'idle', kind: 'verify', t: t }),
        ),
        error ? h('div', { className: 'am-banner am-banner-error', role: 'alert' }, error) : null,
        h('div', { className: 'am-field' },
          h('label', { htmlFor: 'am-verify-command' }, t('verify.command')),
          h('div', { className: 'am-row' },
            h('input', {
              id: 'am-verify-command', className: 'am-input am-grow', type: 'text',
              placeholder: t('create.verifyPlaceholder'), value: command, disabled: busy,
              onChange: function (event) { setCommand(event.target.value) },
            }),
            h('button', { type: 'button', className: 'am-btn', disabled: busy || verify.state === 'running', onClick: save }, busy ? t('verify.saving') : t('verify.save')),
            h('button', { type: 'button', className: 'am-btn am-btn-primary', disabled: busy || verify.state === 'running', onClick: runNow }, verify.state === 'running' ? t('verify.state.running') : t('detail.verifyNow')),
          ),
        ),
        h('label', { className: 'am-checkrow' },
          h('input', {
            type: 'checkbox', checked: auto, disabled: busy || isManaged,
            onChange: function (event) { setAuto(event.target.checked) },
          }),
          h('span', null, t('verify.auto')),
        ),
        h('p', { className: 'am-hint' }, isDeepDive ? t('verify.deepDiveHint') : (isSwarm ? t('verify.swarmHint') : t('verify.failedHint'))),
        h('div', { className: 'am-kv-row', style: { marginTop: '10px' } },
          h('span', null, t('verify.attempts') + ': ' + attempts + ' / ' + maxAttempts),
          h('span', null, t('verify.exitCode') + ': ' + (verify.lastExitCode === null || verify.lastExitCode === undefined ? t('verify.none') : verify.lastExitCode)),
          verify.lastRunAt ? h('span', null, t('verify.lastRunAt') + ': ' + formatTime(verify.lastRunAt)) : null,
          verify.lastDurationMs !== null && verify.lastDurationMs !== undefined ? h('span', null, t('verify.duration') + ': ' + formatDuration(verify.lastDurationMs)) : null,
        ),
        verify.state === 'failed' ? h('p', { className: 'am-hint', role: 'status' }, t('verify.repairRound') + ' ' + attempts + ' / ' + maxAttempts) : null,
        verify.state === 'exhausted' ? h('p', { className: 'am-hint', role: 'status' }, t('verify.exhaustedHint')) : null,
        h('div', { className: 'am-field', style: { marginBottom: 0 } },
          h('span', { className: 'am-label' }, t('verify.output')),
          h('pre', { className: 'am-pre am-verify-output', tabIndex: 0, 'aria-label': t('verify.output') }, verify.lastOutput || t('verify.noOutput')),
        ),
      )
    }

    function ApprovalsSection(props) {
      const { approvals, t } = props
      if (!Array.isArray(approvals) || approvals.length === 0) return null
      return h('section', { className: 'am-card am-card-warn' },
        h('div', { className: 'am-card-head' },
          h('h3', { className: 'am-card-title' }, t('section.approvals')),
          h('span', { className: 'am-pill', 'data-status': 'waiting_approval' }, approvals.length + ' ' + t('approval.pending')),
        ),
        h('p', { className: 'am-hint' }, t('approvals.hint')),
        h('ul', { className: 'am-approvals' }, approvals.map(function (item, index) {
          return h('li', { key: item.id || index, className: 'am-approval' },
            h('div', { className: 'am-approval-head' },
              h('strong', null, item.toolName || 'tool'),
              item.time ? h('span', { className: 'am-approval-time' }, formatTime(item.time)) : null,
            ),
            item.reason ? h('div', { className: 'am-approval-reason' }, item.reason) : null,
            h('button', { type: 'button', className: 'am-btn am-btn-small', onClick: function () { props.onOpen() } }, t('approvals.open')),
          )
        })),
      )
    }

    function TodoSection(props) {
      const todos = Array.isArray(props.todos) ? props.todos : []
      const t = props.t
      return h('section', { className: 'am-card' },
        h('div', { className: 'am-card-head' },
          h('h3', { className: 'am-card-title' }, t('section.todos')),
          todos.length > 0 ? h('span', { className: 'am-count' }, todos.filter(function (item) { return item.status === 'completed' }).length + ' / ' + todos.length) : null,
        ),
        todos.length === 0
          ? h('p', { className: 'am-empty-inline' }, t('todo.empty'))
          : h('ul', { className: 'am-todos' }, todos.map(function (todo, index) {
              return h('li', { key: index, className: 'am-todo', 'data-status': todo.status || 'pending' },
                h('span', { className: 'am-todo-mark', 'aria-hidden': 'true' }, todo.status === 'completed' ? '✓' : todo.status === 'in_progress' ? '●' : '○'),
                h('span', { className: 'am-todo-text' }, todo.content),
                h('span', { className: 'am-todo-state' }, t('todo.' + (todo.status || 'pending'))),
              )
            })),
      )
    }

    function ChangesSection(props) {
      const t = props.t
      const list = Array.isArray(props.changes) ? props.changes : []
      const [confirm, setConfirm] = useState('')
      const [expanded, setExpanded] = useState(function () { return new Set() })
      const [error, setError] = useState('')
      const locked = props.busy || props.active

      useEffect(function () {
        setExpanded(function (previous) {
          const valid = new Set(list.map(function (change) { return change.path }))
          let changed = false
          const next = new Set()
          previous.forEach(function (value) {
            if (valid.has(value)) next.add(value)
            else changed = true
          })
          return changed ? next : previous
        })
      }, [props.changes])

      function toggle(path) {
        setExpanded(function (previous) {
          const next = new Set(previous)
          if (next.has(path)) next.delete(path)
          else next.add(path)
          return next
        })
      }

      async function confirmAction() {
        if (!confirm) return
        const mode = confirm
        setConfirm('')
        setError('')
        try {
          if (mode === 'undo') await props.onUndo()
          else await props.onAccept()
        } catch (err) {
          setError(localizedError(err, t))
        }
      }

      if (list.length === 0) {
        return h('section', { className: 'am-card', id: 'am-detail-changes' },
          h('h3', { className: 'am-card-title' }, t('section.changes')),
          h('p', { className: 'am-empty-inline' }, t('changes.empty')),
          h('p', { className: 'am-hint' }, t('changes.emptyHint')),
        )
      }

      return h('section', { className: 'am-card', id: 'am-detail-changes' },
        h('div', { className: 'am-card-head' },
          h('h3', { className: 'am-card-title' }, t('section.changes')),
          h('div', { className: 'am-row' },
            h('button', { type: 'button', className: 'am-btn am-btn-small am-btn-danger', disabled: locked, onClick: function () { setConfirm('undo') } }, t('changes.undo')),
            h('button', { type: 'button', className: 'am-btn am-btn-small', disabled: locked, onClick: function () { setConfirm('accept') } }, t('changes.accept')),
          ),
        ),
        props.active ? h('p', { className: 'am-hint', style: { marginBottom: '10px' } }, t('changes.activeHint')) : null,
        error ? h('div', { className: 'am-banner am-banner-error', role: 'alert' }, error) : null,
        confirm ? h('div', { className: 'am-confirm', role: 'group', 'aria-live': 'polite' },
          h('span', null, confirm === 'undo' ? t('changes.undoConfirm') : t('changes.acceptConfirm')),
          h('button', {
            type: 'button',
            className: confirm === 'undo' ? 'am-btn am-btn-small am-btn-danger' : 'am-btn am-btn-small am-btn-primary',
            disabled: locked, autoFocus: true, onClick: confirmAction,
          }, t('changes.confirm')),
          h('button', { type: 'button', className: 'am-btn am-btn-small', disabled: locked, onClick: function () { setConfirm('') } }, t('changes.cancel')),
        ) : null,
        h('div', { className: 'am-change-list' }, list.map(function (change) {
          const isOpen = expanded.has(change.path)
          const statusText = t('changes.' + change.status)
          return h('div', { key: change.path, className: 'am-change' },
            h('button', {
              type: 'button', className: 'am-change-head',
              'aria-expanded': isOpen ? 'true' : 'false',
              onClick: function () { toggle(change.path) },
            },
              h('span', { className: 'am-change-path', title: change.path }, change.displayPath),
              h('span', { className: 'am-change-status', 'data-status': change.status }, statusText === 'changes.' + change.status ? change.status : statusText),
              h('span', { className: 'am-change-counts' }, '+' + change.added + ' -' + change.deleted),
            ),
            isOpen ? h('div', {
              className: 'am-diff', tabIndex: 0, role: 'group',
              'aria-label': t('changes.diffLabel') + ' ' + change.displayPath,
            },
              change.binary
                ? h('p', { className: 'am-empty-inline' }, t('changes.binary'))
                : change.oversized
                  ? h('p', { className: 'am-empty-inline' }, t('changes.oversized'))
                  : change.ops && change.ops.length > 0
                    ? h('div', { className: 'am-diff-lines' }, change.ops.map(function (op, index) {
                        return h('div', { key: index, className: 'am-diff-line am-diff-' + op.type },
                          op.type === 'add'
                            ? h('span', { className: 'am-sr-only' }, t('changes.lineAdded') + ': ')
                            : op.type === 'del'
                              ? h('span', { className: 'am-sr-only' }, t('changes.lineDeleted') + ': ')
                              : null,
                          h('span', { className: 'am-diff-sign', 'aria-hidden': 'true' }, op.type === 'add' ? '+' : op.type === 'del' ? '-' : ' '),
                          h('span', { className: 'am-diff-text' }, op.text || ' '),
                        )
                      }))
                    : h('p', { className: 'am-empty-inline' }, t('changes.noneDone')),
              change.truncated ? h('p', { className: 'am-hint', style: { padding: '0 10px 6px' } }, t('changes.truncated')) : null,
            ) : null,
          )
        })),
      )
    }

    function renderLogEntry(entry, index, t) {
      if (!entry) return null
      const entryKey = typeof entry.seq === 'number' ? 'seq-' + entry.seq : 'idx-' + index
      if (entry.kind === 'turn') {
        const turnLabel = t('log.turn')
          + (typeof entry.turn === 'number' ? ' ' + entry.turn : '')
          + ' ' + t(entry.state === 'start' ? 'log.started' : 'log.ended')
          + (entry.state === 'end' && entry.reason ? ' · ' + reasonLabel(entry.reason, t) : '')
        return h('div', { key: entryKey, className: 'am-log-turn' }, turnLabel)
      }
      const isTool = entry.kind === 'tool'
      let toolStatus = null
      if (isTool) {
        toolStatus = entry.status === 'running' ? t('log.running') : entry.status === 'error' ? t('log.error') : t('log.done')
      }
      const kindLabel = entry.kind === 'user' ? t('log.user')
        : entry.kind === 'verify' ? t('log.verify')
          : entry.kind === 'assistant' ? t('log.assistant')
            : isTool ? (t('log.tool') + (entry.name ? ' · ' + entry.name : ''))
              : entry.kind === 'approval' ? t('log.approval')
                : String(entry.kind || 'event')
      return h('div', { key: entryKey, className: 'am-log-item', 'data-kind': entry.kind || 'event' },
        h('div', { className: 'am-log-head' },
          h('span', { className: 'am-log-kind' }, kindLabel),
          toolStatus ? h('span', { className: 'am-log-status', 'data-status': entry.status || '' }, toolStatus) : null,
          entry.kind === 'approval' && entry.status
            ? h('span', { className: 'am-log-status', 'data-status': entry.status }, approvalLabel(entry.status, t))
            : null,
          typeof entry.time === 'number' && entry.time ? h('span', { className: 'am-log-time' }, formatTime(entry.time)) : null,
        ),
        isTool && entry.args ? h('div', { className: 'am-log-line' },
          h('span', { className: 'am-log-label' }, t('log.args') + ': '),
          h('code', null, entry.args),
        ) : null,
        entry.kind === 'approval' && entry.reason ? h('div', { className: 'am-log-line' }, entry.reason) : null,
        entry.text ? h('div', { className: 'am-log-text' }, entry.text) : null,
        isTool && entry.result ? h('div', { className: 'am-log-line am-log-result' },
          h('span', { className: 'am-log-label' }, t('log.result') + ': '),
          h('span', null, entry.result),
        ) : null,
      )
    }

    function LogSection(props) {
      const entries = Array.isArray(props.log) ? props.log : []
      const t = props.t
      return h('section', { className: 'am-card' },
        h('h3', { className: 'am-card-title' }, t('section.activity')),
        entries.length === 0
          ? h('p', { className: 'am-empty-inline' }, t('log.empty'))
          : h('div', { className: 'am-log', tabIndex: 0, role: 'log', 'aria-label': t('section.activity') }, entries.map(function (entry, index) {
              return renderLogEntry(entry, index, t)
            })),
      )
    }

    function DeepDiveSection(props) {
      const { task, onOpen, t } = props
      const dd = task.deepDive
      if (!dd) return null
      const rounds = Array.isArray(dd.rounds) ? dd.rounds : []
      const stage = dd.stage || 'idle'
      const report = dd.report
      const usage = dd.usage || {}
      const total = usage.total || {}
      const stageKey = 'deepDive.stage.' + stage
      const stageLabel = t(stageKey) === stageKey ? stage : t(stageKey)
      function roleAgent(name) {
        return (task.agents || []).find(function (agent) { return agent && agent.name === name })
      }
      function roleState(name) {
        const agent = roleAgent(name)
        const state = agent && agent.state ? agent.state : 'idle'
        return state
      }
      function roundVerdictLabel(verdict) {
        const key = 'deepDive.verdict.' + verdict
        const label = t(key)
        return label === key ? verdict : label
      }
      function roundVerdictTone(verdict) {
        if (verdict === 'passed') return 'completed'
        if (verdict === 'circuit-broken') return 'failed'
        return 'running'
      }
      const breakerText = report && !report.converged
        ? (report.breaker_reason === 'repeated-verifier-failure'
            ? t('deepDive.breaker.repeated-verifier-failure')
            : report.breaker_reason === 'max-rounds'
              ? t('deepDive.breaker.max-rounds')
              : t('error.deepDiveBreaker'))
        : ''

      return h('section', { className: 'am-team am-deep', 'aria-labelledby': 'am-deep-section-title' },
        h('div', { className: 'am-deep-head' },
          h('h3', { className: 'am-card-title', id: 'am-deep-section-title' }, t('deepDive.section')),
          h('span', { className: 'am-pill', 'data-status': deepDiveStageTone(stage) }, stageLabel),
          h('span', { className: 'am-mini' }, t('deepDive.round') + ' ' + (dd.round || 0) + ' / ' + (dd.max_rounds || 3)),
          h('span', { className: 'am-mini', 'data-state': (total.totalTokens || 0) > 0 ? 'passed' : 'idle' }, t('deepDive.tokens') + ' · ' + formatTokens(total.totalTokens || 0)),
        ),
        h('p', { className: 'am-hint' }, t('deepDive.hint')),
        h('div', { className: 'am-team-list' }, ['solver', 'critic', 'verifier'].map(function (name) {
          const agent = roleAgent(name)
          if (!agent) return null
          return h('div', {
            key: name, className: 'am-team-card',
            'data-lead': name === 'solver' ? 'true' : 'false',
          },
            h('div', { className: 'am-team-head' },
              h('span', { className: 'am-team-name' }, t('deepDive.roles.' + name)),
              h('span', { className: 'am-team-model' }, agentModelLabel(agent, t)),
              h(StatusPill, { status: roleState(name), t: t }),
              h('span', { className: 'am-team-actions' },
                agent.sessionId ? h('button', {
                  type: 'button', className: 'am-linkbtn',
                  onClick: function () { onOpen(agent.sessionId) },
                }, t('detail.open')) : null,
              ),
            ),
            agent.role ? h('p', { className: 'am-team-role' }, agent.role) : null,
            agent.error ? h('div', {
              className: 'am-banner am-banner-error', role: 'alert',
              style: { marginTop: '8px', marginBottom: 0 },
            }, localizeTaskError(agent.error, t)) : null,
          )
        })),
        dd.error && !report ? h('div', {
          className: 'am-banner am-banner-error', role: 'alert', style: { marginTop: '10px' },
        }, localizeTaskError(dd.error, t)) : null,
        rounds.length === 0
          ? h('p', { className: 'am-empty-inline' }, t('deepDive.noRounds'))
          : h('div', { className: 'am-deep-rounds' }, rounds.map(function (round, index) {
              const findings = Array.isArray(round.critic_findings) ? round.critic_findings : []
              const highCount = findings.filter(function (item) { return item && item.severity === 'high' }).length
              const residual = Array.isArray(round.residual_risks) ? round.residual_risks : []
              const verdict = round.verdict || 'continue'
              const isLatest = index === rounds.length - 1
              const roundUsage = round.round_usage || {}
              const roundTokens = (roundUsage.solver && roundUsage.solver.totalTokens ? roundUsage.solver.totalTokens : 0)
                + (roundUsage.critic && roundUsage.critic.totalTokens ? roundUsage.critic.totalTokens : 0)
                + (roundUsage.verifier && roundUsage.verifier.totalTokens ? roundUsage.verifier.totalTokens : 0)
              return h('details', {
                key: round.round, className: 'am-deep-round',
                open: isLatest ? true : undefined,
              },
                h('summary', { className: 'am-deep-round-head' },
                  h('span', { className: 'am-deep-round-title' }, t('deepDive.round') + ' ' + round.round),
                  h('span', {
                    className: 'am-mini',
                    'data-state': findings.length > 0 ? (highCount > 0 ? 'failed' : 'idle') : 'passed',
                  }, findings.length > 0 ? t('deepDive.criticFindings') + ' · ' + findings.length : t('deepDive.noFindings')),
                  h('span', {
                    className: 'am-mini',
                    'data-state': round.verifier_status === 'PASS' ? 'passed' : 'failed',
                  }, round.verifier_status === 'PASS' ? 'PASS' : 'FAIL'),
                  h('span', {
                    className: 'am-pill', 'data-status': roundVerdictTone(verdict),
                  }, roundVerdictLabel(verdict)),
                ),
                h('div', { className: 'am-deep-round-body' },
                  round.hypothesis ? h('div', { className: 'am-deep-block' },
                    h('span', { className: 'am-meta-label' }, t('deepDive.hypothesis')),
                    h('p', { className: 'am-deep-text' }, round.hypothesis),
                  ) : null,
                  round.patch_diff ? h('details', { className: 'am-deep-sub' },
                    h('summary', null, t('deepDive.patchDiff')),
                    h('pre', { className: 'am-pre' }, round.patch_diff),
                  ) : null,
                  h('div', { className: 'am-deep-block' },
                    h('span', { className: 'am-meta-label' }, t('deepDive.criticFindings')),
                    findings.length === 0
                      ? h('p', { className: 'am-hint', style: { margin: '4px 0 0' } }, t('deepDive.noFindings'))
                      : h('ul', { className: 'am-deep-findings' }, findings.map(function (finding, findingIndex) {
                          const severity = finding && finding.severity ? finding.severity : 'medium'
                          return h('li', { key: findingIndex, 'data-severity': severity },
                            h('span', {
                              className: 'am-mini' + (severity === 'medium' ? ' am-mini-warn' : ''),
                              'data-state': severity === 'high' ? 'failed' : 'idle',
                            }, severity),
                            h('span', null, finding && finding.counter_example ? finding.counter_example : ''),
                          )
                        })),
                    round.critic_summary ? h('p', { className: 'am-deep-text' }, round.critic_summary) : null,
                  ),
                  residual.length > 0 ? h('div', { className: 'am-deep-block' },
                    h('span', { className: 'am-meta-label' }, t('deepDive.residualRisks')),
                    h('ul', { className: 'am-deep-findings' }, residual.map(function (risk, riskIndex) {
                      return h('li', { key: riskIndex }, risk)
                    })),
                  ) : null,
                  h('div', { className: 'am-deep-block' },
                    h('span', { className: 'am-meta-label' }, t('deepDive.verifierStatus') + ' · ' + (round.verifier_status === 'PASS' ? 'PASS' : 'FAIL')),
                    round.evidence_log ? h('pre', { className: 'am-pre am-deep-evidence' }, round.evidence_log) : null,
                  ),
                  round.host_verify && round.host_verify.ran ? h('div', { className: 'am-deep-block' },
                    h('span', { className: 'am-meta-label' }, t('deepDive.hostVerify') + ' · ' + t('deepDive.hostVerifyExit') + ' ' + (round.host_verify.exit_code === null || round.host_verify.exit_code === undefined ? '—' : round.host_verify.exit_code) + (round.host_verify.timed_out ? ' (timeout)' : '')),
                    round.host_verify.output ? h('pre', { className: 'am-pre' }, round.host_verify.output) : null,
                  ) : null,
                  roundTokens > 0 ? h('p', { className: 'am-hint' },
                    t('deepDive.roundUsage') + ' · ' + t('deepDive.roles.solver') + ' ' + formatTokens(roundUsage.solver && roundUsage.solver.totalTokens)
                    + ' · ' + t('deepDive.roles.critic') + ' ' + formatTokens(roundUsage.critic && roundUsage.critic.totalTokens)
                    + ' · ' + t('deepDive.roles.verifier') + ' ' + formatTokens(roundUsage.verifier && roundUsage.verifier.totalTokens),
                  ) : null,
                  round.error ? h('div', {
                    className: 'am-banner am-banner-error', role: 'alert', style: { marginTop: '8px', marginBottom: 0 },
                  }, localizeTaskError(round.error, t)) : null,
                ),
              )
            })),
        report ? h('div', { className: 'am-deep-report' },
          h('h4', { className: 'am-deep-report-title' }, t('deepDive.report')),
          !report.converged ? h('div', { className: 'am-banner am-banner-error', role: 'alert' }, breakerText || t('error.deepDiveBreaker')) : null,
          report.best_round ? h('p', { className: 'am-hint' }, t('deepDive.bestRound') + ' · ' + report.best_round + ' / ' + report.rounds) : null,
          h('div', { className: 'am-deep-block' },
            h('span', { className: 'am-meta-label' }, t('deepDive.finalSolution')),
            h('p', { className: 'am-deep-text' }, report.final_solution || '—'),
          ),
          h('div', { className: 'am-deep-block' },
            h('span', { className: 'am-meta-label' }, t('deepDive.changeSummary')),
            h('p', { className: 'am-deep-text' }, report.change_summary || '—'),
          ),
          report.patch_diff ? h('details', { className: 'am-deep-sub' },
            h('summary', null, t('deepDive.patchDiff')),
            h('pre', { className: 'am-pre' }, report.patch_diff),
          ) : null,
          h('div', { className: 'am-deep-block' },
            h('span', { className: 'am-meta-label' }, t('deepDive.verifiedBoundaries')),
            h('p', { className: 'am-deep-text' }, report.verified_boundaries || '—'),
          ),
          h('div', { className: 'am-deep-block' },
            h('span', { className: 'am-meta-label' }, t('deepDive.uncoveredRisks')),
            h('p', { className: 'am-deep-text' }, report.uncovered_risks || '—'),
          ),
        ) : null,
        (total.totalTokens || 0) > 0 ? h('p', { className: 'am-hint' },
          t('deepDive.tokens') + ' · ' + t('deepDive.roles.solver') + ' ' + formatTokens(usage.solver && usage.solver.totalTokens)
          + ' · ' + t('deepDive.roles.critic') + ' ' + formatTokens(usage.critic && usage.critic.totalTokens)
          + ' · ' + t('deepDive.roles.verifier') + ' ' + formatTokens(usage.verifier && usage.verifier.totalTokens),
        ) : null,
      )
    }

    function SwarmSection(props) {
      const { task, t, rpc, showNotice, onRefresh, onOpen } = props
      const sw = task.swarm || {}
      const workers = Array.isArray(sw.workers) ? sw.workers : []
      const board = Array.isArray(sw.board) ? sw.board : []
      const coordinator = (Array.isArray(task.agents) && task.agents.find(function (agent) { return agent.name === 'coordinator' })) || (task.agents || [])[0] || {}
      const verifierAgent = (Array.isArray(task.agents) && task.agents.find(function (agent) { return agent.name === 'verifier' })) || (task.agents || [])[1] || {}
      const verifier = sw.verifier || {}
      const stage = sw.stage || 'idle'
      const report = sw.report || null
      const [authorFilter, setAuthorFilter] = useState('')
      const [topicFilter, setTopicFilter] = useState('')
      const [retryBusy, setRetryBusy] = useState(false)
      const [retryError, setRetryError] = useState('')

      const authors = []
      for (const message of board) if (message.from && !authors.includes(message.from)) authors.push(message.from)
      const topics = []
      for (const message of board) if (message.topic && !topics.includes(message.topic)) topics.push(message.topic)
      const filteredBoard = board.filter(function (message) {
        if (authorFilter && message.from !== authorFilter) return false
        if (topicFilter && message.topic !== topicFilter) return false
        return true
      })
      const stageKey = 'swarm.stage.' + stage
      const stageLabel = (function () { const label = t(stageKey); return label === stageKey ? stage : label })()
      const canRetry = task.status !== 'running' && workers.some(function (worker) { return ['failed', 'timed_out', 'cancelled'].includes(worker.status) })

      function workerLabel(status) {
        const key = 'swarm.workerStatus.' + status
        const label = t(key)
        return label === key ? status : label
      }
      function verifierLabel(status) {
        const key = 'swarm.verifierStatus.' + status
        const label = t(key)
        return label === key ? status : label
      }
      function expectedAckers(message) {
        if (message.to === '@all') return workers.map(function (worker) { return worker.name }).filter(function (name) { return name !== message.from })
        if (message.to === '@verifier' || message.to === '@coordinator') return []
        const target = String(message.to || '').replace(/^@/, '')
        if (!target || target === message.from) return []
        return workers.some(function (worker) { return worker.name === target }) ? [target] : []
      }
      function isAcked(message) {
        const expected = expectedAckers(message)
        if (expected.length === 0) return true
        const got = (sw.board_acks && Array.isArray(sw.board_acks[message.id])) ? sw.board_acks[message.id] : []
        return expected.every(function (name) { return got.includes(name) })
      }
      async function retryFailed() {
        if (retryBusy) return
        setRetryBusy(true)
        setRetryError('')
        try {
          await rpc('retrySwarmFailed', { taskId: task.taskId })
          showNotice(t('swarm.retryStarted'))
          await onRefresh()
        } catch (err) {
          setRetryError(localizedError(err, t))
        } finally {
          setRetryBusy(false)
        }
      }
      function showDiff() {
        if (typeof document === 'undefined') return
        const el = document.getElementById('am-detail-changes')
        if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }

      const workerCards = workers.map(function (worker, index) {
        const workerSession = worker.session_id
        const tone = worker.status === 'done' ? 'completed' : (worker.status === 'running' ? 'running' : (worker.status === 'waiting' ? 'waiting_approval' : (['failed', 'timed_out'].includes(worker.status) ? 'failed' : (worker.status === 'cancelled' ? 'cancelled' : 'pending'))))
        const duration = worker.started_at && worker.finished_at ? formatDuration(worker.finished_at - worker.started_at) : '—'
        const tokens = worker.usage && worker.usage.totalTokens ? formatTokens(worker.usage.totalTokens) : '0'
        return h('div', { key: worker.name + '-' + index, className: 'am-team-card', 'data-lead': 'false' },
          h('div', { className: 'am-team-head' },
            h('span', { className: 'am-team-name' }, worker.name),
            h('span', { className: 'am-team-model' }, t('swarm.duration') + ': ' + duration + ' · ' + t('swarm.tokens') + ': ' + tokens),
            h('span', { className: 'am-pill', 'data-status': tone }, workerLabel(worker.status)),
            h('span', { className: 'am-team-actions' },
              workerSession ? h('button', { type: 'button', className: 'am-linkbtn', onClick: function () { onOpen(workerSession) } }, t('detail.open')) : null,
            ),
          ),
          h('p', { className: 'am-team-role' }, t('swarm.goalLabel') + ': ' + (worker.goal || '—')),
          h('div', { className: 'am-swarm-scope' },
            h('span', { className: 'am-meta-label' }, t('swarm.files')),
            (worker.file_scope || []).map(function (file) { return h('code', { key: file, className: 'am-swarm-chip' }, file) }),
          ),
          (worker.changed_files || []).length > 0 ? h('div', { className: 'am-swarm-scope' },
            h('span', { className: 'am-meta-label' }, t('swarm.changedFiles')),
            worker.changed_files.map(function (file) { return h('code', { key: file, className: 'am-swarm-chip' }, file) }),
          ) : null,
          (worker.blockers || []).length > 0 ? h('div', { className: 'am-banner am-banner-error', role: 'alert', style: { marginTop: '8px', marginBottom: 0 } },
            h('strong', null, t('swarm.blockers') + ': '),
            h('span', null, worker.blockers.join('; ')),
          ) : null,
          worker.error ? h('div', { className: 'am-banner am-banner-error', role: 'alert', style: { marginTop: '8px', marginBottom: 0 } }, localizeTaskError(worker.error, t)) : null,
          worker.summary ? h('div', { className: 'am-team-output' },
            h('span', { className: 'am-team-output-label' }, t('agent.output')),
            h('div', null, String(worker.summary).slice(0, 1600) + (String(worker.summary).length > 1600 ? '…' : '')),
          ) : null,
        )
      })

      return h('section', { className: 'am-team am-swarm', 'aria-labelledby': 'am-swarm-section-title' },
        h('div', { className: 'am-swarm-head' },
          h('div', null,
            h('h3', { className: 'am-card-title', id: 'am-swarm-section-title' }, t('swarm.section') + ' · ' + stageLabel),
            h('p', { className: 'am-hint', style: { margin: '4px 0 0' } },
              t('swarm.workerCount') + ': ' + workers.filter(function (worker) { return worker.status === 'done' }).length + '/' + workers.length
              + ' · ' + t('swarm.boardCount') + ': ' + board.length
              + ' · ' + t('swarm.maxConcurrency') + ': ' + (sw.max_concurrency || 3)
              + (sw.use_worktree ? ' · ' + t('swarm.worktree') : '')),
          ),
          h('div', { className: 'am-row' },
            canRetry ? h('button', { type: 'button', className: 'am-btn am-btn-small am-btn-primary', disabled: retryBusy, onClick: retryFailed }, retryBusy ? t('swarm.retrying') : t('swarm.retryFailed')) : null,
            h('button', { type: 'button', className: 'am-btn am-btn-small', onClick: showDiff }, t('swarm.showDiff')),
          ),
        ),
        retryError ? h('div', { className: 'am-banner am-banner-error', role: 'alert' }, retryError) : null,
        sw.conflict ? h('div', { className: 'am-banner am-banner-error', role: 'alert' },
          t('swarm.conflict') + ': ' + (sw.conflict.worker || '') + ' / ' + (sw.conflict.file || '') + ' — ' + (sw.conflict.reason || '')) : null,
        h('div', { className: 'am-swarm-grid' },
          h('div', { className: 'am-swarm-col' },
            h('div', { className: 'am-swarm-block' },
              h('div', { className: 'am-swarm-block-head' },
                h('h4', null, t('swarm.plan')),
                h('span', { className: 'am-mini' }, t('swarm.planAttempts') + ': ' + (sw.plan_attempts || 0) + '/' + (sw.max_plan_attempts || 2)),
              ),
              sw.summary || sw.verification_focus
                ? h('div', null,
                    sw.summary ? h('p', { className: 'am-team-role' }, sw.summary) : null,
                    sw.verification_focus ? h('p', { className: 'am-hint', style: { margin: '4px 0 0' } }, t('swarm.verificationFocus') + ': ' + sw.verification_focus) : null,
                  )
                : h('p', { className: 'am-hint', style: { margin: '4px 0 0' } }, t('swarm.noPlan')),
            ),
            h('div', { className: 'am-swarm-block' },
              h('div', { className: 'am-swarm-block-head' }, h('h4', null, t('swarm.workerTracks'))),
              h('div', { className: 'am-swarm-roles' },
                h('div', { className: 'am-team-card', 'data-lead': 'true' },
                  h('div', { className: 'am-team-head' },
                    h('span', { className: 'am-team-name' }, t('swarm.coordinator') + ' · coordinator'),
                    h('span', { className: 'am-team-model' }, agentModelLabel(coordinator, t)),
                    h(StatusPill, { status: coordinator.state === 'completed' ? 'completed' : (coordinator.state === 'failed' ? 'failed' : (coordinator.state === 'running' ? 'running' : 'idle')), t: t }),
                    h('span', { className: 'am-team-actions' },
                      task.sessionId ? h('button', { type: 'button', className: 'am-linkbtn', onClick: function () { onOpen(task.sessionId) } }, t('detail.open')) : null,
                    ),
                  ),
                  coordinator.role ? h('p', { className: 'am-team-role' }, coordinator.role) : null,
                ),
                workerCards.length > 0 ? workerCards : h('p', { className: 'am-hint' }, t('swarm.noWorkers')),
                h('div', { className: 'am-team-card', 'data-lead': 'false' },
                  h('div', { className: 'am-team-head' },
                    h('span', { className: 'am-team-name' }, t('swarm.verifier') + ' · verifier'),
                    h('span', { className: 'am-team-model' }, agentModelLabel(verifierAgent, t)),
                    h('span', { className: 'am-pill', 'data-status': verifier.status === 'passed' ? 'completed' : (verifier.status === 'running' ? 'running' : (['failed', 'error'].includes(verifier.status) ? 'failed' : 'pending')) }, verifierLabel(verifier.status || 'pending')),
                    h('span', { className: 'am-team-actions' },
                      verifier.session_id ? h('button', { type: 'button', className: 'am-linkbtn', onClick: function () { onOpen(verifier.session_id) } }, t('detail.open')) : null,
                    ),
                  ),
                  verifierAgent.role ? h('p', { className: 'am-team-role' }, verifierAgent.role) : null,
                ),
              ),
            ),
          ),
          h('div', { className: 'am-swarm-col' },
            h('div', { className: 'am-swarm-block' },
              h('div', { className: 'am-swarm-block-head' },
                h('h4', null, t('swarm.board')),
                h('span', { className: 'am-mini' }, board.length + ' ' + t('swarm.boardCount')),
              ),
              h('div', { className: 'am-swarm-filters' },
                h('label', { htmlFor: 'am-swarm-author-filter' }, t('swarm.boardFilterAuthor')),
                h('select', {
                  id: 'am-swarm-author-filter', className: 'am-input am-swarm-select', value: authorFilter,
                  onChange: function (event) { setAuthorFilter(event.target.value) },
                },
                  h('option', { value: '' }, t('swarm.boardAll')),
                  authors.map(function (author) { return h('option', { key: author, value: author }, author) }),
                ),
                h('label', { htmlFor: 'am-swarm-topic-filter' }, t('swarm.boardFilterTopic')),
                h('select', {
                  id: 'am-swarm-topic-filter', className: 'am-input am-swarm-select', value: topicFilter,
                  onChange: function (event) { setTopicFilter(event.target.value) },
                },
                  h('option', { value: '' }, t('swarm.boardAll')),
                  topics.map(function (topic) { return h('option', { key: topic, value: topic }, t('swarm.topic.' + topic)) }),
                ),
              ),
              filteredBoard.length > 0
                ? h('div', { className: 'am-swarm-board', tabIndex: 0, 'aria-label': t('swarm.board') }, filteredBoard.map(function (message) {
                    return h('div', { key: message.id, className: 'am-swarm-msg', 'data-topic': message.topic },
                      h('div', { className: 'am-swarm-msg-head' },
                        h('span', { className: 'am-swarm-msg-from' }, message.from + ' → ' + message.to),
                        h('span', { className: 'am-swarm-chip', 'data-topic': message.topic }, t('swarm.topic.' + message.topic)),
                        h('span', { className: 'am-hint', style: { margin: 0 } }, formatTime(message.ts * 1000)),
                        message.requires_ack ? h('span', { className: 'am-mini' }, isAcked(message) ? t('swarm.boardAckDone') : t('swarm.boardAckPending')) : null,
                      ),
                      h('p', { className: 'am-swarm-msg-summary' }, message.summary),
                      (message.affected_symbols || []).length > 0 ? h('div', { className: 'am-swarm-msg-meta' }, 'symbols: ' + message.affected_symbols.join(', ')) : null,
                      (message.ref_files || []).length > 0 ? h('div', { className: 'am-swarm-msg-meta' }, 'files: ' + message.ref_files.join(', ')) : null,
                    )
                  }))
                : h('p', { className: 'am-hint' }, t('swarm.boardEmpty')),
            ),
          ),
        ),
        h('div', { className: 'am-swarm-block' },
          h('div', { className: 'am-swarm-block-head' },
            h('h4', null, t('swarm.report')),
            report ? h('span', { className: 'am-pill', 'data-status': report.passed ? 'completed' : 'failed' }, t('swarm.conclusion.' + (report.conclusion || (report.passed ? 'PASS' : 'FAIL')))) : null,
          ),
          report
            ? h('div', null,
                report.summary ? h('p', { className: 'am-team-role' }, report.summary) : null,
                h('div', { className: 'am-swarm-scope' },
                  h('span', { className: 'am-meta-label' }, t('swarm.tokens')),
                  h('span', { className: 'am-swarm-chip' }, 'Coordinator ' + formatTokens(report.usage?.coordinator?.totalTokens || sw.usage?.coordinator?.totalTokens || 0)),
                  h('span', { className: 'am-swarm-chip' }, 'Workers ' + formatTokens(report.usage?.workers?.totalTokens || sw.usage?.workers?.totalTokens || 0)),
                  h('span', { className: 'am-swarm-chip' }, 'Verifier ' + formatTokens(report.usage?.verifier?.totalTokens || sw.usage?.verifier?.totalTokens || 0)),
                  h('span', { className: 'am-swarm-chip' }, 'Total ' + formatTokens(report.usage?.total?.totalTokens || sw.usage?.total?.totalTokens || 0)),
                  report.total_duration_ms != null ? h('span', { className: 'am-swarm-chip' }, t('swarm.duration') + ' ' + formatDuration(report.total_duration_ms)) : null,
                ),
                (report.worker_summaries || []).length > 0 ? h('div', { className: 'am-swarm-report-list' },
                  h('span', { className: 'am-meta-label' }, t('swarm.workerTracks')),
                  report.worker_summaries.map(function (item) {
                    return h('div', { key: item.name, className: 'am-swarm-report-row' },
                      h('code', { className: 'am-swarm-chip' }, item.name),
                      h('span', { className: 'am-mini' }, workerLabel(item.status)),
                      (item.files || []).map(function (file) { return h('code', { key: file, className: 'am-swarm-chip' }, file) }),
                      h('span', { className: 'am-mini' }, t('swarm.tokens') + ' ' + formatTokens(item.tokens || 0)),
                      item.duration_ms != null ? h('span', { className: 'am-mini' }, t('swarm.duration') + ' ' + formatDuration(item.duration_ms)) : null,
                      item.error ? h('span', { className: 'am-mini' }, item.error) : null,
                    )
                  })) : null,
                (report.board_highlights || []).length > 0 ? h('div', { className: 'am-swarm-report-list' },
                  h('span', { className: 'am-meta-label' }, t('swarm.boardHighlights')),
                  report.board_highlights.map(function (message) {
                    return h('div', { key: message.id, className: 'am-swarm-report-row' },
                      h('span', { className: 'am-swarm-chip', 'data-topic': message.topic }, t('swarm.topic.' + message.topic)),
                      h('span', { className: 'am-mini' }, message.from + ' → ' + message.to + ': ' + message.summary),
                    )
                  })) : null,
                h('details', { className: 'am-swarm-details' },
                  h('summary', null, t('swarm.verifiedBoundaries')),
                  h('pre', { className: 'am-pre am-swarm-pre', tabIndex: 0 }, report.verified_boundaries || '—'),
                ),
                (report.unresolved_issues || []).length > 0 ? h('div', { className: 'am-swarm-report-list' },
                  h('span', { className: 'am-meta-label' }, t('swarm.unresolved')),
                  report.unresolved_issues.map(function (issue, index) {
                    return h('div', { key: index, className: 'am-swarm-report-row' }, h('span', { className: 'am-mini' }, '• ' + issue))
                  })) : null,
              )
            : h('div', null,
                h('p', { className: 'am-hint' }, t('swarm.noReport')),
                verifier.summary ? h('p', { className: 'am-team-role' }, verifier.summary) : null,
                verifier.evidence_log ? h('pre', { className: 'am-pre am-swarm-pre', tabIndex: 0 }, verifier.evidence_log) : null,
              ),
        ),
      )
    }

    function AgentTeamSection(props) {
      const { agents, leadTask, onOpen, t } = props
      const list = Array.isArray(agents) ? agents : []
      if (list.length === 0) return null
      if (list.length === 1 && !(list[0].role && String(list[0].role).trim())) return null
      return h('section', { className: 'am-team', 'aria-labelledby': 'am-team-section-title' },
        h('h3', { className: 'am-card-title', id: 'am-team-section-title' }, t('section.team') + ' · ' + list.length),
        h('div', { className: 'am-team-list' }, list.map(function (agent, index) {
          const status = agent.status || (agent.isLead ? leadTask.displayStatus : 'pending')
          const openId = agent.sessionId || (agent.isLead ? leadTask.sessionId : '')
          const role = agent.role && String(agent.role).trim() ? String(agent.role).trim() : ''
          const output = agent.lastAssistantText && String(agent.lastAssistantText).trim() ? String(agent.lastAssistantText).trim() : ''
          return h('div', {
            key: (agent.name || 'agent') + '-' + index,
            className: 'am-team-card',
            'data-lead': agent.isLead ? 'true' : 'false',
          },
            h('div', { className: 'am-team-head' },
              h('span', { className: 'am-team-name' }, (agent.isLead ? t('agent.lead') : t('agent.worker')) + ' · ' + agent.name),
              h('span', { className: 'am-team-model' }, agentModelLabel(agent, t)),
              h(StatusPill, { status: status, t: t }),
              agent.teamTaskId ? h('span', { className: 'am-mini' }, t('agent.teamTask') + ' #' + agent.teamTaskId) : null,
              h('span', { className: 'am-team-actions' },
                openId ? h('button', {
                  type: 'button', className: 'am-linkbtn',
                  onClick: function () { onOpen(openId) },
                }, t('detail.open')) : null,
              ),
            ),
            role
              ? h('p', { className: 'am-team-role' }, role)
              : h('p', { className: 'am-hint', style: { margin: '5px 0 0' } }, t('agent.roleEmpty')),
            agent.error ? h('div', {
              className: 'am-banner am-banner-error', role: 'alert',
              style: { marginTop: '8px', marginBottom: 0 },
            }, localizeTaskError(agent.error, t)) : null,
            output ? h('div', { className: 'am-team-output' },
              h('span', { className: 'am-team-output-label' }, t('agent.output')),
              h('div', null, output.slice(0, 2000) + (output.length > 2000 ? '…' : '')),
            ) : null,
          )
        })),
      )
    }

    function TaskDetail(props) {
      const { detail, rpc, busy, onRefresh, onOpen, onCancel, onRemove, showNotice, t } = props
      const [confirmAction, setConfirmAction] = useState('')
      if (!detail) {
        return h('section', { className: 'am-card am-empty-detail' },
          h('h2', { className: 'am-card-title' }, t('task.noTasks')),
          h('p', { className: 'am-hint' }, t('task.selectHint')),
        )
      }
      const task = detail
      const canCancel = task.status !== 'cancelled' && (
        task.status === 'running'
        || task.displayStatus === 'running'
        || task.displayStatus === 'verifying'
        || task.displayStatus === 'waiting_approval'
      )
      const canRemove = task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled'
      const active = task.status === 'running'
        || task.displayStatus === 'running'
        || task.displayStatus === 'verifying'
        || task.displayStatus === 'waiting_approval'
      const verifyCommand = task.verifyCommand || ''
      const autoVerify = task.autoVerify !== false
      const taskError = task.status === 'cancelled' ? '' : localizeTaskError(task.error, t)
      const isDeepDive = task.mode === 'deep-dive'
      const isSwarm = task.mode === 'swarm'

      async function handleUndo() {
        const result = await rpc('undoChanges', { taskId: task.taskId })
        if (result && Array.isArray(result.failed) && result.failed.length > 0) {
          throw new Error(t('changes.undoFailed') + ' ' + result.failed.map(function (item) {
            return item.path + ': ' + item.message
          }).join('; '))
        }
        showNotice(t('changes.undoDone'))
        await onRefresh()
      }

      async function handleAccept() {
        await rpc('acceptChanges', { taskId: task.taskId })
        showNotice(t('changes.acceptDone'))
        await onRefresh()
      }

      return h('div', { className: 'am-detail' },
        h('section', { className: 'am-card am-detail-head' },
          h('div', { className: 'am-detail-title-row' },
            h('div', { className: 'am-detail-title-wrap' },
              h('h2', { className: 'am-detail-title' }, task.title || task.sessionId),
              h(StatusPill, { status: task.displayStatus, t: t }),
            ),
            h('div', { className: 'am-row am-detail-actions' },
              h('button', { type: 'button', className: 'am-btn am-btn-primary', onClick: function () { onOpen(task.sessionId) } }, t('detail.open')),
              canCancel ? h('button', { type: 'button', className: 'am-btn am-btn-danger', disabled: busy, onClick: function () { setConfirmAction('cancel') } }, t('detail.cancel')) : null,
              canRemove ? h('button', { type: 'button', className: 'am-btn', disabled: busy, onClick: function () { setConfirmAction('remove') } }, t('detail.remove')) : null,
            ),
          ),
          confirmAction ? h('div', { className: 'am-confirm', role: 'group', 'aria-live': 'polite' },
            h('span', null, confirmAction === 'cancel' ? t('detail.cancelConfirm') : t('detail.removeConfirm')),
            h('button', {
              type: 'button',
              className: confirmAction === 'cancel' ? 'am-btn am-btn-small am-btn-danger' : 'am-btn am-btn-small am-btn-primary',
              disabled: busy, autoFocus: true,
              onClick: function () {
                const action = confirmAction
                setConfirmAction('')
                if (action === 'cancel') onCancel(task.taskId)
                else onRemove(task.taskId)
              },
            }, t('changes.confirm')),
            h('button', { type: 'button', className: 'am-btn am-btn-small', disabled: busy, onClick: function () { setConfirmAction('') } }, t('changes.cancel')),
          ) : null,
          h('p', { className: 'am-detail-goal' }, task.goal),
          taskError ? h('div', { className: 'am-banner am-banner-error', role: 'alert' }, t('detail.error') + ': ' + taskError) : null,
          h('div', { className: 'am-meta-grid' },
            h('div', null, h('span', { className: 'am-meta-label' }, t('detail.session')), h('code', { className: 'am-code' }, task.sessionId)),
            h('div', null, h('span', { className: 'am-meta-label' }, t('detail.cwd')), h('code', { className: 'am-code' }, task.cwd)),
            h('div', null, h('span', { className: 'am-meta-label' }, t('detail.created')), h('span', null, formatTime(task.createdAt))),
            h('div', null, h('span', { className: 'am-meta-label' }, t('detail.updated')), h('span', null, formatTime(task.updatedAt))),
            h('div', null, h('span', { className: 'am-meta-label' }, t('detail.model')), h('span', null, agentModelLabel(
              Array.isArray(task.agents) && task.agents.length > 0
                ? task.agents[0]
                : { apiProfileId: task.apiProfileId, apiProfileName: task.apiProfileName, provider: task.llmProvider, model: task.llmModel },
              t,
            ))),
            h('div', null, h('span', { className: 'am-meta-label' }, t('detail.state')), h('span', null, task.isLive ? t('detail.live') : t('detail.cold'))),
          ),
        ),
        isDeepDive
          ? h(DeepDiveSection, { task: task, onOpen: onOpen, t: t })
          : (isSwarm
            ? h(SwarmSection, { task: task, t: t, rpc: rpc, showNotice: showNotice, onRefresh: onRefresh, onOpen: onOpen })
            : h(AgentTeamSection, { agents: task.agents, leadTask: task, onOpen: onOpen, t: t })),
        h(VerifySection, {
          key: task.taskId + ':' + verifyCommand + ':' + (autoVerify ? '1' : '0'),
          task: task, detail: task, rpc: rpc, showNotice: showNotice,
          onChanged: onRefresh, t: t,
        }),
        h(ApprovalsSection, { approvals: task.approvals, onOpen: function () { onOpen(task.sessionId) }, t: t }),
        h(TodoSection, { todos: task.todos, t: t }),
        h(ChangesSection, {
          taskId: task.taskId, changes: task.changes, busy: busy, active: active,
          onUndo: handleUndo, onAccept: handleAccept, t: t,
        }),
        h(LogSection, { log: task.log, t: t }),
      )
    }

    function apply(ctx) {
      ctx.effect(function () { return ctx.locale.register(NS, dicts) }, 'agent-manager: locale')
      ctx.effect(installStyles, 'agent-manager: styles')
      const boundT = ctx.locale.bind(NS)
      const translate = function (key) {
        const value = boundT(key)
        if (typeof value === 'string' && value !== key) return value
        return dicts.en[key] || key
      }

      function AgentManagerPage() {
        const t = translate
        const rpc = useMemo(function () { return createRpc(ctx) }, [])
        const [snapshotData, setSnapshotData] = useState(null)
        const [detail, setDetail] = useState(null)
        const [selectedId, setSelectedId] = useState('')
        const [loading, setLoading] = useState(true)
        const [refreshing, setRefreshing] = useState(false)
        const [busy, setBusy] = useState(false)
        const [pageError, setPageError] = useState('')
        const [loadError, setLoadError] = useState('')
        const [notice, setNotice] = useState('')
        const [createOpen, setCreateOpen] = useState(false)
        const [apiOpen, setApiOpen] = useState(false)
        const disposedRef = useRef(false)
        const selectedIdRef = useRef('')
        const loadControllerRef = useRef(null)
        const loadSeqRef = useRef(0)
        const inFlightRef = useRef(false)
        const newTaskRef = useRef(null)
        const tRef = useRef(t)
        tRef.current = t

        const load = useCallback(function (manual, targetId) {
          if (disposedRef.current) return Promise.resolve()
          if (!manual && !targetId && inFlightRef.current) return Promise.resolve()
          const seq = ++loadSeqRef.current
          if (loadControllerRef.current) {
            try { loadControllerRef.current.abort() } catch {}
          }
          const controller = new AbortController()
          loadControllerRef.current = controller
          inFlightRef.current = true
          if (manual) setRefreshing(true)
          const timeoutId = setTimeout(function () {
            try { controller.abort() } catch {}
          }, 15000)
          return rpc('snapshot', {}, controller.signal).then(function (snap) {
            if (disposedRef.current || seq !== loadSeqRef.current) return null
            setSnapshotData(snap)
            const tasks = snap && Array.isArray(snap.tasks) ? snap.tasks : []
            let id = targetId || selectedIdRef.current
            if (!id || !tasks.some(function (task) { return task.taskId === id })) {
              id = tasks[0] ? tasks[0].taskId : ''
            }
            selectedIdRef.current = id
            setSelectedId(id)
            if (!id) {
              setDetail(null)
              return null
            }
            return rpc('detail', { taskId: id }, controller.signal).then(function (nextDetail) {
              if (!disposedRef.current && seq === loadSeqRef.current && selectedIdRef.current === id) setDetail(nextDetail)
            })
          }).then(function () {
            if (!disposedRef.current && seq === loadSeqRef.current) setLoadError('')
          }).catch(function (err) {
            if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR' || err.code === 'gateway/cancelled')) return
            if (!disposedRef.current && seq === loadSeqRef.current) setLoadError(localizedError(err, tRef.current))
          }).then(function () {
            clearTimeout(timeoutId)
            if (seq === loadSeqRef.current) inFlightRef.current = false
            if (!disposedRef.current) {
              setLoading(false)
              if (manual) setRefreshing(false)
            }
          })
        }, [rpc])

        useEffect(function () {
          disposedRef.current = false
          load(false)
          const timer = setInterval(function () {
            if (typeof document !== 'undefined' && document.hidden) return
            load(false)
          }, 2400)
          function onVisibility() {
            if (typeof document !== 'undefined' && !document.hidden) load(false)
          }
          if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibility)
          }
          return function () {
            disposedRef.current = true
            clearInterval(timer)
            if (loadControllerRef.current) {
              try { loadControllerRef.current.abort() } catch {}
            }
            if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
              document.removeEventListener('visibilitychange', onVisibility)
            }
          }
        }, [load])

        useEffect(function () {
          if (!notice) return undefined
          const timer = setTimeout(function () {
            if (!disposedRef.current) setNotice('')
          }, 5000)
          return function () { clearTimeout(timer) }
        }, [notice])

        function selectTask(id) {
          if (!id || id === selectedIdRef.current) return
          selectedIdRef.current = id
          setSelectedId(id)
          setDetail(null)
          load(false, id)
        }

        function openConversation(sessionId) {
          try {
            const workspace = serviceOf(ctx, 'uiWorkspace')
            if (workspace && typeof workspace.openSession === 'function') {
              workspace.openSession(sessionId)
              return
            }
            const layout = serviceOf(ctx, 'layout')
            if (layout && typeof layout.selectPanel === 'function') {
              layout.selectPanel('conversation')
              return
            }
          } catch {}
          setPageError(tRef.current('error.openSession'))
        }

        async function handleCreate(payload) {
          const result = await rpc('createTask', payload)
          if (disposedRef.current) return result
          setPageError('')
          setCreateOpen(false)
          setNotice(tRef.current('notice.created'))
          selectedIdRef.current = result.taskId
          setSelectedId(result.taskId)
          setDetail(null)
          await load(false, result.taskId)
          return result
        }

        async function withBusy(action, noticeKey) {
          if (busy) return
          setBusy(true)
          setPageError('')
          try {
            await action()
            if (noticeKey) setNotice(tRef.current(noticeKey))
            await load(false, selectedIdRef.current)
          } catch (err) {
            if (!disposedRef.current) setPageError(localizedError(err, tRef.current))
          } finally {
            if (!disposedRef.current) setBusy(false)
          }
        }

        function handleCancel(taskId) {
          return withBusy(function () { return rpc('cancelTask', { taskId: taskId }) }, 'notice.cancelled')
        }

        function handleRemove(taskId) {
          return withBusy(function () { return rpc('removeTask', { taskId: taskId }) }, 'notice.removed')
        }

        const handleRefresh = function () {
          return load(true, selectedIdRef.current)
        }

        function handleApiChanged(apiList) {
          if (disposedRef.current) return
          setSnapshotData(function (previous) {
            if (!previous) return previous
            return { ...previous, apis: Array.isArray(apiList) ? apiList : [] }
          })
        }

        const tasks = snapshotData && Array.isArray(snapshotData.tasks) ? snapshotData.tasks : []
        const stats = snapshotData && snapshotData.stats ? snapshotData.stats : {}
        const config = snapshotData && snapshotData.config ? snapshotData.config : {}
        const apis = snapshotData && Array.isArray(snapshotData.apis) ? snapshotData.apis : []
        const apiAdapterRegistered = !snapshotData || snapshotData.apiAdapterRegistered !== false
        const configuredApis = apis.filter(function (profile) { return profile && profile.configured === true })
        const count = tasks.length

        let content
        if (loading && !snapshotData) {
          content = h('div', { className: 'am-loading', role: 'status' }, t('page.loading'))
        } else if (!snapshotData) {
          content = h('div', { className: 'am-empty' },
            h('div', { className: 'am-empty-title' }, t('page.loadError')),
            h('div', null, t('page.loadErrorHint')),
            h('button', { type: 'button', className: 'am-btn am-btn-primary', style: { marginTop: '12px' }, onClick: handleRefresh }, t('page.retry')),
          )
        } else if (tasks.length === 0 && !createOpen) {
          content = h('div', { className: 'am-empty' },
            h('div', { className: 'am-empty-title' }, t('page.emptyTitle')),
            h('div', null, t('page.emptyHint')),
            h('button', { type: 'button', className: 'am-btn am-btn-primary', style: { marginTop: '12px' }, onClick: function () { setCreateOpen(true) } }, t('page.newTask')),
          )
        } else if (tasks.length === 0) {
          content = null
        } else {
          content = h('div', { className: 'am-grid' },
            h('aside', { className: 'am-side', 'aria-label': t('page.tasks') },
              h('h2', { className: 'am-side-title' }, t('page.tasks') + ' · ' + count),
              h('div', { className: 'am-task-list' }, tasks.map(function (task) {
                return h(TaskCard, {
                  key: task.taskId, task: task, selected: task.taskId === selectedId,
                  onSelect: selectTask, t: t,
                })
              })),
            ),
            h('div', { className: 'am-detail-wrap', role: 'region', 'aria-label': t('task.detailsLabel') },
              detail && detail.taskId === selectedId
                ? h(TaskDetail, {
                    detail: detail, rpc: rpc, busy: busy,
                    onRefresh: handleRefresh, onOpen: openConversation,
                    onCancel: handleCancel, onRemove: handleRemove,
                    showNotice: setNotice, t: t,
                  })
                : h('section', { className: 'am-card am-empty-detail' },
                    selectedId
                      ? h('p', { className: 'am-loading', role: 'status' }, t('task.loadingDetail'))
                      : h('h2', { className: 'am-card-title' }, t('task.noTasks')),
                    selectedId ? null : h('p', { className: 'am-hint' }, t('task.selectHint')),
                  ),
            ),
          )
        }

        return h('div', { className: 'am-page' },
          h('div', { className: 'am-head' },
            h('div', null,
              h('h1', { className: 'am-title' }, t('page.title')),
              h('p', { className: 'am-sub' }, t('page.subtitle')),
            ),
            h('div', { className: 'am-head-side' },
              h('span', { className: 'am-count' },
                (stats.total !== undefined ? stats.total : count) + ' ' + t('page.total')
                + ' · ' + (stats.running || 0) + ' ' + t('page.runningCount')
                + ' · ' + (stats.completed || 0) + ' ' + t('page.completedCount')
                + ' · ' + (stats.failed || 0) + ' ' + t('page.failedCount')
              ),
              stats.approvals > 0 ? h('span', { className: 'am-mini am-mini-warn' }, t('section.approvals') + ' · ' + stats.approvals) : null,
              apis.length > 0 ? h('span', {
                className: 'am-mini',
                'data-state': configuredApis.length > 0 && apiAdapterRegistered ? 'passed' : 'idle',
              }, configuredApis.length > 0
                ? 'API · ' + configuredApis.length
                : t('api.status.notConfigured')) : null,
              h('button', {
                type: 'button', className: 'am-btn',
                onClick: function () { setApiOpen(function (previous) { return !previous }) },
              }, t('api.button')),
              h('button', { type: 'button', className: 'am-btn', disabled: refreshing, onClick: handleRefresh }, refreshing ? t('page.refreshing') : t('page.refresh')),
              h('button', {
                type: 'button', ref: newTaskRef, className: 'am-btn am-btn-primary',
                onClick: function () { setCreateOpen(true) },
              }, t('page.newTask')),
            ),
          ),
          pageError ? h('div', { className: 'am-banner am-banner-error', role: 'alert' },
            h('span', null, pageError),
            h('button', { type: 'button', className: 'am-linkbtn', onClick: function () { setPageError('') } }, t('page.dismiss')),
          ) : null,
          loadError && snapshotData ? h('div', { className: 'am-banner am-banner-error', role: 'alert' },
            h('span', null, loadError),
            h('button', { type: 'button', className: 'am-linkbtn', onClick: function () { setLoadError('') } }, t('page.dismiss')),
          ) : null,
          notice ? h('div', { className: 'am-banner am-banner-ok', role: 'status' }, notice) : null,
          apiOpen ? h(ApiProfilesPanel, {
            apis: apis,
            apiAdapterRegistered: apiAdapterRegistered,
            rpc: rpc,
            onChanged: handleApiChanged,
            onClose: function () { setApiOpen(false) },
            t: t,
          }) : null,
          createOpen ? h(CreateTaskForm, {
            config: config, apis: apis, onCreate: handleCreate,
            onCancel: function () {
              setCreateOpen(false)
              setTimeout(function () {
                if (newTaskRef.current && typeof newTaskRef.current.focus === 'function') newTaskRef.current.focus()
              }, 0)
            },
            t: t,
          }) : null,
          content,
          h('p', { className: 'am-note' }, t('page.note')),
        )
      }

      ctx.slots.inject('sidebar.panellist', function () {
        return ctx.slots.register({
          name: 'sidebar.panellist', id: 'agent-manager', order: 24,
          label: function () {
            const value = boundT('nav.label')
            return typeof value === 'string' && value !== 'nav.label' ? value : dicts.en['nav.label']
          },
        }, NavIcon)
      })
      ctx.slots.inject('main', function () {
        return ctx.slots.register({ name: 'main', key: 'agent-manager' }, AgentManagerPage)
      })
    }

    return {
      inject: ['slots', 'locale'],
      apply: apply,
      __test: { createRpc, unwrap, formatTime, localizedError, approvalLabel, dicts },
    }
  },
})
