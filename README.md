# Launcher for Claude Code

[Leia em português](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/README.pt-BR.md)

Opens the official Claude Code chat in VS Code and Cursor and shows, file by file, what Claude changed, so you can accept or reject each change.

Independent extension: it is not made or maintained by Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic.

![Reviewing a request: open a change, compare side by side, accept everything](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/review.gif)

## What it does

- **Opens the chat** in the sidebar or in editor tabs, from the icon in the editor title or the **Claude** item in the status bar. In Cursor, where the Claude Code sidebar ends up inside the Explorer, these shortcuts show the chat in a tab instead. The launcher view lists the project's conversations so you can resume any of them.
- **Reviews Claude's changes.** Every file Claude edits shows up in **Changes**, grouped by your request, with the diff and what Claude said before editing. Accept or reject a whole file, a single hunk or a whole request, in the panel or right in the editor, and undo a reject.
- **Captures what commands changed.** Formatters, `npm install`, code generators and MCP tools change files without going through Claude's edit tools. At the end of each Claude reply, the launcher compares the project with how it was when you sent the request and lists those changes as **Changed by a command**, ready to review and reject.
- **Copies a summary for your PR.** One click puts a Markdown summary of the changes, grouped by request, on the clipboard.
- **Manages skills, rules, agents, MCP servers, permissions and hooks** in tabs of their own, including in multi-root workspaces.
- **Orchestrator (experimental).** The **Orchestrator** tab takes a request and hands it to the `orquestra` CLI, which comes with the extension. The CLI plans it, shows you the plan, runs each step on Claude Code or Codex with your own subscription login, commits one step at a time on an `orquestra/…` branch, runs the project's test and, if you ask, opens the PR. Nothing is edited before you confirm the plan: when the request is vague, the planner asks first, and you can ask for changes to the plan or remove steps. When the job finishes or stops, a notification tells you and the card says what to do. The extension itself never runs `git` or `gh`. [How it works](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/orchestrator/README.md).

Chat, sign-in, models and permissions stay with the official **Claude Code** extension (`anthropic.claude-code`).

| Changes in the sidebar | Conversations | Permissions |
| --- | --- | --- |
| ![Changes in the sidebar](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/changes-sidebar.png) | ![Conversations](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/conversations.png) | ![Permissions](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/permissions.png) |

## Getting started

The walkthrough (**Launcher for Claude Code: Open the Walkthrough**) opens on install and takes you through these steps:

1. Install the official Claude Code extension. The launcher offers an **Install** button.
2. Open the project folder.
3. Run **Turn On Change Log**. The hook runs with `node`, so Node.js must be on your `PATH`.
4. Start a **new** conversation and ask for an edit. Claude loads hooks when a conversation starts, so conversations that were already open record nothing.
5. Review the change in **Changes** or in the editor.

| Shortcut | Windows and Linux | macOS |
| --- | --- | --- |
| Next / previous hunk by Claude | `Alt+]` / `Alt+[` | `Ctrl+Alt+]` / `Ctrl+Alt+[` |
| Accept / reject the hunk at the cursor | `Alt+Shift+Y` / `Alt+Shift+N` | `Ctrl+Alt+Y` / `Ctrl+Alt+N` |

## Choose your workflow

- **Conversations**: open a new Claude Code chat or resume a conversation for questions and interactive edits.
- **Changes**: inspect edits from those conversations, compare diffs and accept or reject files or hunks. Enable the change log before starting a new conversation.
- **Orchestrator**: describe a task that should go through a plan, step commits, a project test and an optional review and PR. It requires a local git repository and at least one signed-in provider CLI; it does not require both providers.

## Guided tasks, from plan to result

1. Open **Orchestrator** and choose the project folder in a multi-root workspace. Open **Orchestrator settings** (or **Review settings** on first use). Set the **Test command** and **Base branch**, then **Save settings**. You can also set the planning language and default provider. Saving creates or updates `.orquestra/project.json`; review and commit that configuration before planning. No JSON editing is needed for these fields.
2. Return to **Tasks**, read the Claude, Codex and GitHub availability reasons, and select an available provider. Describe the expected result and relevant files. **Attach files** adds specifications or examples; check their contents before sending. Use **Generate plan** to start planning. This does not authorize model edits, but the base test runs after a plan is produced.
3. If asked questions, use **Answer and plan**, or **Plan without answering** to accept the planner's assumptions. Expand the plan to check the goal, each step's completion criteria, editable files, references and turn limits. Use **Ask for changes** and **Redo the plan**, or a step's trash icon, before confirmation. The last remaining step cannot be removed. If replanning fails, the previous plan remains: the requested change has not been applied.
4. Before **Confirm and run**, check the branch, configured test, affected files and **Base test**. Leave **Open a PR at the end** unchecked for local execution. Checking it changes the action to **Confirm and run (with PR)**: after a passing test, the CLI can push and open a PR with `gh`. Check the destination shown on the card; it may be the starting branch rather than the configured base branch. Confirmation runs and commits the steps; the confirmed plan can no longer be rewritten.
5. Follow the card's stage, completed and skipped step counts, and next action. Expand it for details or open the **Orquestra** output channel. At the end, check **Last test**, **Review** and the PR result separately: a passing test does not mean a current review approved the result or a PR opened. With cross review enabled, unresolved findings can hold an automatic PR even when the test passes. Inspect them before **Open PR**; **View PR** opens an existing PR.

The effective defaults without a project file are `npm test`, base branch `main`, preferred provider Claude, two repair cycles, a 900-second test timeout and a 1,800-second timeout per model call. The base test is on; cross review and worktrees are off. With no model override, the provider CLI chooses its model; the review model falls back to the planning model. The planning language follows the request unless configured. PR creation is opt-in (`origin`, non-draft by default).

Under **Advanced**, configure models per stage, the model call timeout, repair cycles (0–2), **Cross review** and **One worktree per job**. Saving the form preserves other project fields. **Create project configuration** instead writes and opens a starter JSON: it enables cross review and uses `npm test`, or a deliberately failing placeholder if a readable `package.json` has no test script. This template differs from continuing with the effective defaults. Worktree `setup`, shell permissions, base-test/test-timeout options and remote/draft PR options remain in the project JSON; the form does not configure them.

## Find and recover tasks

**Recent tasks** shows up to 20 non-archived tasks from the selected folder, newest by creation time, not last activity. Search matches text in the request or goal, ignoring case; it does not search IDs, files, logs, archives or older tasks outside the loaded list. Combine it with **All**, **In progress**, **Awaiting action** or **Completed**; counts cover all loaded tasks, regardless of the search. Quota waits count as in progress; questions, confirmation and recovery need action; a passed test or opened PR counts as completed. **Clear filters** resets search and filter. For older tasks, use `orquestra list` and `orquestra status <id>` in a terminal.

| Situation | Next action |
| --- | --- |
| Provider unavailable | Read its reason, install or sign in to that CLI as needed, then **Check again**. Choose an available provider explicitly if the preferred one is unavailable. An unavailable provider blocks planning with that selection. |
| GitHub unavailable | Continue locally without a PR. Only pushing/opening a PR needs `gh` signed in and a suitable remote; configure it and use **Open PR** later. |
| Local changes in the working tree | Commit or stash your changes before proceeding. For independent execution, enable **One worktree per job** and configure `setup` if dependencies need installation; the project configuration itself must still be committed. |
| Base test already fails | Fix the environment/test first, or make fixing it part of the plan before confirming. Otherwise repairs may spend quota on a pre-existing failure. If the test leaves generated files, ignore/clean those files before confirmation. |
| Paused for quota | The other available provider can take over. If neither can continue, wait or use **Resume**. With `autoResume` on (default), a known reset time triggers one automatic attempt while VS Code is open; without a known time, resume manually. |
| Interrupted or stopped task | Reopen its card and read the reason. **Resume** reconciles committed steps instead of repeating them. Preserve any edits you need before **Resume, discarding leftovers**: it removes uncommitted leftovers on the job branch, with limited backup copies, while keeping committed steps. |
| Test or step still fails | Follow the offered action: rerun the test, try more turns (up to 40), try the other provider, skip an eligible step, or **Continue in chat**. The latter copies context and opens a new Claude conversation. **Archive** removes the task from the list while retaining its branch. |

## Privacy and local data

- Review snapshots and orchestrator job records are stored locally, on the machine hosting the workspace. Local storage does not mean local model processing: requests, attached text/images, repository context and partial edits may be sent to the selected Claude or Codex providers through their CLIs, including a fallback provider on quota handover. Provider processing follows your account and provider policies. Review attachments before sending; history exclusions do not guarantee that a provider cannot receive the same content through another context path. Choosing a PR also sends the branch and PR content to the configured GitHub remote.
- The change log adds hooks to the project's `.claude/settings.local.json` and keeps copies in `.claude/launcher-changes/`, which gets its own `.gitignore`. The hook only observes: it never approves or blocks a tool, and it never runs anything from your project.
- To capture what commands changed, the hook notes the project state when you send a request and keeps copies of text files, within half of the storage budget and up to 2,000 files. `.git`, `node_modules`, `.claude` and what the project's `.gitignore` files list (in any folder, with `!` negations) are skipped. Turn it off with `claudeCodeLauncher.captureCommandChanges`.
- `.env` files, private keys, certificates and credential files are never copied (`claudeCodeLauncher.historyExcludedPatterns`). Reviewed history is cleaned up after 30 days.
- Changes made outside Claude (by you or other programs) are not captured.

## Remote windows, WSL and containers

The launcher runs where your workspace is, like the official extension: in WSL, over SSH or in a dev container, the hook uses that machine's `node` and conversations live in that machine's `~/.claude`. Install Node.js 22+ there. **Reveal in file manager** reveals in the Explorer instead (or copies the path), and where the file system has no trash, rejecting a created file stops and asks you to delete it by hand: the launcher never deletes permanently.

## Requirements

- VS Code 1.94 or later, or a compatible Cursor.
- The official Claude Code extension.
- Node.js 22 or later on the `PATH` of the machine where the workspace is, for the change log.
- A trusted workspace. The launcher stays off in Restricted Mode.
- For the Orchestrator tab only: `git`, the Claude Code CLI (`claude`) or the Codex CLI (`codex`) signed in with a subscription, and `gh` signed in to open PRs. The tab checks each one before it calls a model.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `claudeCodeLauncher.language` | `auto` | Interface language: `auto` follows the editor (Portuguese or English), or pick `en` or `pt-br` |
| `claudeCodeLauncher.inlineChanges` | `true` | Shows review markers in the editor |
| `claudeCodeLauncher.captureCommandChanges` | `true` | Also captures what terminal commands, MCP tools and generators changed |
| `claudeCodeLauncher.historyExcludedPatterns` | sensitive files | Paths that are never copied into the history |
| `claudeCodeLauncher.historyRetentionDays` | `30` | Days to keep reviewed history; `0` keeps it |
| `claudeCodeLauncher.historyMaxStorageMB` | `128` | Storage budget; new captures pause when it is reached |
| `claudeCodeLauncher.manageEditorGroups` | `false` | Lets the launcher keep file tabs out of the chat's editor group |
| `claudeCodeLauncher.showStatusBarItem` | `true` | Shows the **Claude** item in the status bar |
| `claudeCodeLauncher.hookExecutionMode` | `auto` | How the hook is registered; `disabled` turns it off |
| `claudeCodeLauncher.orchestrator.cliPath` | empty | Another copy of the `orquestra` CLI for the Orchestrator tab. Empty uses the one that comes with the extension. Machine setting: a project cannot change it |
| `claudeCodeLauncher.orchestrator.autoResume` | `true` | Resumes a job of the Orchestrator tab that paused for quota at the time the limit message gave, while VS Code is open |

## Learn more

- [Full reference](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/docs/REFERENCE.md): review semantics, command capture, capture diagnostics, local data, remote windows, recovery and development.
- [What the tests prove](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/docs/VERIFICATION.md).
- [The orchestrator](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/orchestrator/README.md): commands, `.orquestra/project.json`, safety checks and tests.
- [Changelog](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/CHANGELOG.md).

Licensed under MIT.
