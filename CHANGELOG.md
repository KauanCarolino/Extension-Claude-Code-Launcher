# Changelog

The project follows [Semantic Versioning](https://semver.org/) from 1.0.0 on. [Versão em português](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/CHANGELOG.pt-BR.md).

## 1.10.0

### Added

- **Local models in Agent Lobby Chat.** Choose Local in the model picker to download or select an Ollama model. Keep it in its own session and switch manually to Codex or Claude Code to continue in the same tab. Hugging Face models (`hf.co/...`) can be downloaded too.

### Fixed

- **Command changes between edits.** When a command changed a file and Claude edited it later in the same reply, the command's change was lost from the review. Now both show up, in order.
- **Orchestrator: jobs that come with the repository.** A job committed in a cloned repository is no longer resumed, not even by itself when the quota resets.
- **Orchestrator: a repository created outside the step.** When the model creates a git repository outside the step's files, the folder goes to the job's copy instead of crashing the run.
- **Orchestrator on Windows.** Text with `%NAME%` passed to a `.cmd` command arrives as written, instead of turning into the variable's value.
- **Files with very long lines.** Comparing minified files no longer freezes the editor.
- **Review after a crash.** A crash in the middle of a write no longer leaves the review blocked or the capture paused, and an empty ownership record can be recovered. Each recovery keeps only the three newest backups.
- **Delete All Local Review Data.** The temporary files a crash leaves behind are deleted too.
- **Search with accents.** A new state in the middle of an accent no longer replaces the panel's text box.
- **Terminal command notice.** `env` with a program and `sort -uo` now count as commands that may change files.
- **Folders without a trash.** When the system cannot move a file to the trash, the notice now says so, names the other possible cause (another program using the file) and what to do. Nothing is deleted permanently.

## 1.9.1 — 2026-12-30

### Fixed

- **Rejecting with format on save.** A rejection no longer gets stuck when saving changes the restored text. If an interrupted operation can no longer finish, accepting the whole file discards it.
- **Orchestrator: nothing deleted for good.** Files that a discarded attempt does not copy (protected, large or past the limit) are now moved to the job folder instead of being removed.
- **Orchestrator: your files in a worktree.** A job worktree with uncommitted or newly ignored files is no longer removed with them: a finished job keeps it, discarding is refused, and archiving saves them first, nested repositories included.
- **Large files.** Old reviewed edits now leave the history before their texts fill the review storage limit.
- **Reduce motion.** Loading icons stop spinning on every screen, not only in the chat.
- **Orchestrator settings.** Saving replaces the project file at once, so an interrupted save cannot leave it half written.
- **Limits that stayed still.** The home screen and the chat panel now read the usage again while on screen, and **Refresh** shows **Refreshing…** until the new values arrive.
- **Attach files.** The button now opens the file picker directly, for any file type. Importing and exporting a conversation moved to **Share context**.

## 1.9.0 — 2026-12-29

### Added

- **Full Markdown in the chat.** Replies now show tables, quotes, nested lists, task lists, heading levels, italics, strikethrough, dividers and plain web links.
- **Subscription limits.** The home screen and a new **Limits** button in the status bar show how much of the 5-hour and weekly windows of Claude and Codex you have used, and when each one resets. The bar changes color from 80% on. No request is sent to a model.

### Changed

- **New name: Agent Lobby.** Formerly Launcher for Claude Code & Codex. Only the displayed name changed: the extension ID, your settings and the command shortcuts stay the same, and updates keep arriving as before.
- **New icon.** Three agents gathered around the AI sparkle, like a lobby of AIs. The activity bar icon follows the same drawing.
- **Panel navigation with names.** The row of icon-only tabs gave way to the **Conversations** button and the **More areas** menu, where Skills, Plugins, Rules, Agents, MCP, Permissions, Hooks, Orchestrator and Settings appear by name and icon. The button shows the open area.
- **Chat colors.** All conversation tabs use purple. Claude uses orange and Codex uses blue for their messages and composer accents.
- **Agent on every conversation.** The list shows the Claude or Codex tag on open and past conversations alike.
- **Accent color.** The panel's accent now follows the type of theme (dark, light or high contrast). Customizing `claudeCodeLauncher.pendingChangeForeground` still changes the markers of pending changes, but no longer the rest of the panel.
- **Description and README.** They now present the whole extension, not only review, with new pictures of the chat, the Claude + Codex team and MCP servers.

## 1.8.5 — 2026-12-29

### Added

- Settings now shows Codex cache usage alongside Claude in the disk chart and combined total. Cleanup still applies only to Claude.

## 1.8.4 — 2026-12-28

### Added

- In Launcher Chat, drag a tab to change the order of the conversations.
- In Launcher Chat, the open file's label shows the selected lines, and the agent receives their numbers.
- Pasting code just selected in the editor into the chat box inserts a link to its lines, which opens the file there.

## 1.8.3 — 2026-12-24

- When a usage limit is reached and only background commands remain, such as a server, Launcher Chat asks before stopping them. Without an answer, the same agent continues the request when its own quota returns, without stopping anything. After a reported reset, it waits one more minute before resuming.
- Switching agents at the usage limit now also covers a turn the agent started on its own at the end of a background task. If the other agent is not installed, the request returns to the queue, paused.
- While the chat waits for quota, **Stop** also interrupts a response that a background task woke, and the request no longer disappears when that response ends.
- **Accept all** and **Reject all** in the changes panel act only on the listed files, no longer on those of other conversations. **Undo** in a notification undoes the rejection it describes.
- On each update, the changes panel recalculates only the files that changed, which avoids the freezes with many pending files. It no longer loses clicks during an update and keeps the keyboard focus. A file deleted by the AI can be rejected while its tab is open.
- In the changes panel, **Undo request** appears only while something is pending. The copied summary keeps "Created" for a file edited after it was created.

## 1.8.2 — 2026-12-24

- When a usage limit is reached, Launcher Chat automatically sends the request, context and attachments to the other provider (Claude Code or Codex). If both reach their limits, keep the tab open to resume at the earliest known reset. To disable this, go to **Settings → General → Switch agents at the usage limit**.
- The Orchestrator stops discarding changes if a backup fails and checks the worktree path before removal. Jobs with large images appear in the tab again.
- History excludes more credential files by default. The MCP server list masks passwords in URLs and authorization headers. Review data cleanup now accepts up to 10,000 entries.
- Folders opened through a symbolic link show the project's conversations, plugins and MCP servers. The Orchestrator resumes a task paused by quota on its own even if the tab was never opened.

## 1.8.1 — 2026-12-23

- In chat, each message sent to Claude gets **Go back to before this message**: its text returns to the box and the conversation continues in a copy, without what came after. You choose whether files changed from that point on go back too. Anything you accepted or edited later is not overwritten, and the original conversation stays in the history.
- The Conversations tab has a single **New conversation** button. With both Claude Code and Codex installed, it asks which one to open; to skip the question, set **Default chat** in the settings.
- In **Settings → General**, you can hide the launcher's **Permissions** and **Hooks** tabs.

## 1.8.0 — 2026-12-23

- The **Agents and tasks** button sits next to the model picker and stays visible when there are no background tasks.
- A ring next to **Agents and tasks** shows how much of the context is in use. Click it for usage by category, with memory files, agents, MCP tools and skills, and the **Compact** button. Codex only reports the total.
- Chat shows the subagents and background commands of Claude Code and Codex, from every tab. For each one you can see the time, tokens, tool calls and result, open the transcript and stop only that one.
- When the window reloads, the list restores available details and marks previously running items as stopped. The local copy can include command output and is removed when the tab closes.
- Codex subagent details show the user message that led to the task. If Codex cannot stop a single command, the chat offers to restart the tab's agent, stopping all background tasks in that tab.
- Switching agents or closing a tab with something running in the background asks for confirmation.
- On Windows, switching agents, closing the tab or closing the window also stops the commands Claude left in the background. They used to keep running.
- A subagent's permission request no longer expires when the main response ends, and it shows who asked.
- Chat shows as busy when Claude resumes on its own after a background task ends.
- In the chat, `+` exports the conversation context to a file and imports one from another person. The agent receives the imported context with your next message.
- When reopening a long Claude conversation, the chat shows up to 32 MB of it instead of 4 MB.

## 1.7.0 — 2026-12-23

- Chat uses a lighter layout with colors for agents, tool types and status indicators. The appearance follows the editor's light, dark and high contrast themes.
- Chat shares Ponytail's level, Details and counters between Claude and Codex in the same tab, including after a reload. Review and Audit receive the other agent's context immediately.
- Chat restores interrupted and queued requests paused. Each tab can have its own folder and title. Use @ to add context and Ctrl+F or Cmd+F to find messages.
- Under **Model**, choose **Team · Claude → Codex → Claude** for Claude to plan and Codex to implement after confirmation. Once tests pass, the agent that did not write most steps reviews the diff. If quota or access runs out, the available agent can take over planning or implementation. Without a cross review of the tested commit, the automatic PR waits for you to check **View diff**. This choice applies only to this job, including on resume, and enables review even if the project has `review: false`.
- Chat shows questions from Claude, Codex and MCP servers as a form, and asks for permission when Codex wants to use an MCP tool. `/clear` empties the tab. If a tab's conversation was deleted from the computer, the tab says so and continues as a new one.
- On Windows, accepting or rejecting a change while the list was refreshing did nothing. The decision now goes through.

## 1.6.0 — 2026-12-22

### Added

- **Launcher Chat.** A chat view in the secondary sidebar, next to Claude Code and Codex, to talk to Claude Code or Codex from the same message box: agent, model, effort, permission mode, commands with `/` and attachments, including pasted images and files. Conversations live in tabs, and Claude Code and Codex can take turns in the same one: the agent coming in gets what was already said and done; each reply shows the agent, model and effort that wrote it; messages sent during a reply go into a queue you can reorder, pause and cancel; the buttons at the top open the history, the settings and a new conversation; files mentioned in replies open in the editor at the right line; replies and code blocks have a copy button; and tabs come back when the window reloads. It uses the program and sign-in of the official extensions.
- **Plugin bar in the Launcher Chat.** The bar that Claude Code plugins such as ponytail draw above the message box also shows up in the launcher's chat, with working buttons. In Codex, which has no such bars, the chat builds ponytail's, with tokens instead of the cost.
- **Sign-in from the launcher.** When Claude Code or Codex has no sign-in, the Launcher Chat, the Conversations tab and the getting-started guide show a **Sign in** button that opens the official sign-in in a terminal.
- **Codex conversations in the Conversations tab.** Conversations you had with Codex in the open folders show up in the same list, with a **Codex** tag, and a click opens them in the Codex extension (`openai.chatgpt`). They are read from `~/.codex/sessions/` (or `CODEX_HOME`), with the name from Codex's own index; orchestrator runs and subagents stay out.
- **Codex changes in the review.** With Codex on the machine, **Turn On Change Log** also installs the turn capture in `.codex/hooks.json`, so files Codex changes show up in the review like command changes. Codex asks you to approve the hooks once in `/hooks`, and only runs them in trusted folders.
- **New Codex conversation.** With the Codex extension installed, the Conversations tab gets a button that opens a new Codex agent in a tab.
- **Codex in the Skills, Rules and MCP tabs.** Skills from `.agents/skills/`, `~/.agents/skills/` and `~/.codex/skills/`, the `AGENTS.md` files of the project and of `~/.codex/`, and the MCP servers of Codex's `config.toml` appear in their own **Codex** groups. Skills and `AGENTS.md` can be turned on and off and sent to the trash like the others; MCP servers are read-only.

### Changed

- **Revised welcome texts.** The getting-started guide, the extension description and the start screens were rewritten in clearer language, with Codex mentioned where it was missing.
- **Review texts no longer name only Claude.** Commands, settings and panel messages about changes now say "AI", because the changes may come from Claude or Codex.
- **New name: Launcher for Claude Code & Codex.** Only the displayed name changed: the extension ID, your settings and the command shortcuts stay the same, and updates keep arriving as before.

### Fixed

- **Switch agents in the same tab.** Switching between Claude and Codex while a history conversation has not loaded retries loading its context in the current tab. If loading fails, the original conversation stays available to retry instead of opening an empty tab.
- **New setting after an update.** When only the extensions restart, the Settings tab asks to reload the window instead of showing the editor error.

### Internal

- The release workflow reuses a GitHub release that already exists for the tag and only replaces its VSIX, and the host tests retry the editor download. The host tests point `CODEX_HOME` at a temporary folder, so they never read the real Codex sessions.

## 1.5.0 — 2026-12-14

### Added

- **Plugins tab.** Lists your Claude Code plugins by scope and lets you open, enable, disable, install from the marketplaces you already configured and uninstall them. Everything goes through `claude plugin`, and uninstalling keeps the data the plugin saved. New command **Show Plugins**.
- **Settings tab.** The last tab of the launcher view gathers the extension's own settings: interface language, status bar item, change review, local history and orchestrator. Changes go to your user settings. It also shows how much space Claude's cache takes (temporary session files, logs and leftovers), with a pie chart of its share of the disk, and has a button that moves to the trash what has not changed for more than 7 days. New command **Show Settings**.
- **Orchestrator: external images.** Attach PNG, JPEG, GIF or WebP images directly from outside the repository. The planner receives visual input through Claude or Codex, and the job keeps a snapshot for resume and replan (5 MB per image, 20 MB total).
- **Orchestrator: context files.** **Attach files** in the request form of the Orchestrator tab (and `--context <file>` in the CLI, for `plan`, `run` and `replan`) sends specs, examples or notes along with the request. A file of the repository goes by its path: the planner reads it and hands it to the steps that need it. A text file from outside the repository goes in full to the planner (up to 60,000 characters). The job card lists the attached files.
- **Orchestrator: the quota handover keeps the work in progress.** When a model hits its quota in the middle of a step or a repair, the other model gets the uncommitted edits and a note to finish them, instead of starting over from a clean tree. It works both ways, Claude to Codex and Codex to Claude. The plan and the committed steps already carried over; the conversation of the model does not.
- **Orchestrator: resume when the quota comes back.** When the limit message says when the quota resets, the job keeps that time and the card shows it. With the new setting `claudeCodeLauncher.orchestrator.autoResume` (on by default) the tab resumes the job at that time, while VS Code is open. In the terminal, `orquestra resume <id> --wait` waits for it.
- **Orchestrator: cross review.** With `"review": true` in `.orquestra/project.json` (or **Cross review** in the orchestrator settings), after a green test the other model reviews the branch read-only. The problems it finds become one repair; problems left over show on the card and in the PR, and an automatic PR waits for you. New projects created by the tab have it on.
- **Orchestrator: a worktree per job.** With `"worktree": true` (or **One worktree per job**), the job runs in its own git worktree under `~/.orquestra/worktrees/`, so your checkout is never switched and you keep editing while it runs. `"setup"` (such as `npm ci`) prepares the new worktree. The worktree goes away when the job passes, is dropped or is archived, and the card has a button to open it in a new window.
- **Orchestrator: repairs that need a person.** A repair that only deletes lines, or that changes test or translation files, can turn the test green without fixing anything. It is still committed, but flagged: the commit body says why, `orquestra status` and the job card list it, the PR body has a "Repairs to check" section, and an automatic PR waits until you check it and open the PR yourself (`orquestra resume <id> --pr`).
- **Orchestrator: `orquestra --version`.** The CLI now has a version of its own, 0.1.0, on its own semver, apart from the extension (1.4.0 carried it as 0.0.1). Its changes are listed here, under "Orchestrator".
- **Orchestrator: `ORQUESTRA_DEBUG=1`** prints the failures the CLI does not stop for, such as a temporary file that would not go away or a process that had already exited, with where and why.

### Changed

- **Orchestrator: the PR leaves only from the tested commit.** The project test starts on a clean working tree, and the job stops if the branch, the commit or the files change while it runs. When the job changed what validates it (test files, test configuration or scripts the test command uses), the automatic PR waits for you. The card has a **View diff** button, and `orquestra diff <id>` shows the same in the terminal.
- **Orchestrator: a step is fixed in place instead of redone.** When the short check fails, or the model runs out of turns after it already edited files, the same model gets one more call with the uncommitted edits and what is missing, and finishes them instead of starting over. Only if that call fails too are the changes discarded (with a copy, as before) and the step retried.
- **Orchestrator: files outside a step are reverted, not the whole step.** The orchestrator puts those files back the way they were (a copy goes to `.orquestra/jobs/<id>.runs/`) and keeps the rest of the step's work. The step only fails when nothing is left after that.
- **Orchestrator: turn caps.** The short path now starts at 6 turns instead of 4. The cap of each path also learns from the turns that real Claude steps took (the 90th percentile, after 8 steps, never lower than the fixed cap), saved in `~/.orquestra/calibration.json`.
- **Orchestrator: commit bodies come from the diff.** Every step and repair commit lists the files it changes, with the lines added and removed, read from git. The summary the model gave is still there, labeled as its own words, which nothing checks against the diff.
- **Orchestrator: repair commits name the failing test.** `Repair 1: fix failing test "adds"` instead of `Repair 1: fix failing test`, with the failing tests listed in the body. The names are read from the output of node:test, jest, vitest, pytest, `go test` and `cargo test`; with another test runner, the subject names the test command and its exit code.

### Fixed

- **Orchestrator: a model for the review.** `models.<cli>.review` in `.orquestra/project.json` (and **Review** in the models of the orchestrator settings) now picks the reviewer's model. Before, the CLI refused that key and the review always ran on the `plan` model, which is still the fallback.
- **Orchestrator: Stop no longer hangs.** On macOS and Linux, a CLI still running 10 seconds after **Stop** gets SIGKILL, so the tab no longer stays on "stopping" for good.
- **Orchestrator: a list of Codex models.** In the orchestrator settings, each Codex stage is now a list of the models the Codex CLI shows for your account (read from its cache, `~/.codex/models_cache.json`), plus **Other model…** for a name typed by hand. Before, it was only a text box. Without that cache, it still is.
- **Orchestrator: resume when the quota comes back, in every folder.** With several folders in the workspace, a job paused by quota is resumed on its own in any of them, not only in the folder chosen in the tab.
- **Orchestrator: a lock that cannot be removed is reported.** When the CLI could not delete its own lock file at the end, it said nothing, and the next command called the job or the repository busy. Now it prints a warning with the file to delete, and the "could not take the lock" error says why.
- **Orchestrator tab: less disk work while a job runs.** The tab redraws on every line of the live log, and each redraw read `.orquestra/project.json` and looked for the git repository of every workspace folder, synchronously. Now the file is read only when it changed, without blocking, and the folders are looked up again only when the workspace changes or the tab is refreshed.
- **Review: large files can be accepted.** A file over 512 KB that Claude created or changed stayed blocked in the review, and **Accept** and **Accept All** failed, because there was no copy of the before and after. Accepting does not touch the file, so it now works. **Reject** stays blocked, since without the copy there is no way to confirm what would be restored.
- **Capture: wider exclusions that ignore letter case.** `SECRET.PEM` or `.ENV` now fall under the same exclusions as `secret.pem` and `.env`, as Windows and macOS disks already treat them, both for the copied content and for the stored request and explanation. The default `**/credentials.json` became `**/*credential*`, which also catches names like `gcp-credentials.json`. If you changed `claudeCodeLauncher.historyExcludedPatterns`, your list still applies.
- **Capture: unknown content no longer becomes an empty file.** A file that could not be read at the start of the turn shows as unknown content, not as an existing file with no text. Unreadable files and names the log does not accept mark the turn as incomplete instead of dropping out of the list.
- **Review: corrupt state is refused.** An unreadable or lost review state blocks the review instead of falling back to the old format and dropping decisions. A stored copy with the same name and different content is refused, never overwritten. On macOS and Linux, the swap of the state file reaches the disk before moving on, so a power loss does not bring the previous state back.

## 1.4.0 — 2026-12-03

### Added

- **Orchestrator tab (experimental).** A new tab in the launcher view sends a request to the `orquestra` CLI, which plans it, runs each step on Claude Code or Codex with the subscription login of the person running it, commits one step at a time on an `orquestra/<id>-<slug>` branch, runs the project test and, optionally, opens the PR. The plan shows up as a card before any edit: **Confirm and run** or **Discard plan**. While a command runs, the tab shows the live log and a **Stop** button, and an interrupted job continues with **Resume** or **Resume, discarding leftovers**. The extension never runs `git` or `gh` itself; only the CLI does. The project is set up in `.orquestra/project.json` (test command, base branch, deny list, remote). New command **Show Orchestrator**. See `orchestrator/README.md`.
- The `.vsix` carries the `orquestra` CLI as a single file (`dist/orchestrator/cli.js`, built by esbuild, with the quota texts embedded), so the tab works without cloning the repository or running `npm link`.
- Setting `claudeCodeLauncher.orchestrator.cliPath` (machine scope) to point the tab at another copy of the CLI. Empty, the tab uses the orchestrator built next to the extension (development), then the CLI inside the extension, then `orquestra` on `PATH`.
- **A conversation about the plan.** When the request is too vague, the planner asks up to three questions instead of guessing: **Answer and plan**, or **Plan without answering** to let it go on with its best assumptions. A plan that is not confirmed yet takes **Ask for changes** ("drop step 6, merge 5 and 7"), which plans again from the previous plan, and a trash icon per step. The CLI has `orquestra replan <id>`, `orquestra skip <id> <step>` and `orquestra resume --skip <step>` for the same.
- **The plan card shows what you approve:** when each step is done (`doneWhen`), every file it may change and the references it only reads, its path and turn cap, the total turns, and where the PR would go.
- **Base test.** Right after planning, the project test runs once on the starting commit. The card says whether it already fails, and a test that leaves files in the working tree stops the job before a repair would commit them. `"baselineTest": false` in `.orquestra/project.json` turns it off.
- **Stops that say what to do.** Every stop of a job carries a code that the tab translates, with the actions that fit: **Try with more turns**, **Try with codex** (or claude), **Skip step**, **Continue in chat** (copies the job context and opens a new Claude Code conversation) and **Archive** (`orquestra archive <id>`, which keeps the branch). A notification tells you when a job finishes or stops.
- **Live progress.** The live log shows each tool the model uses and the turn it is on.
- **Usage on the card:** what the CLIs reported, and how much of it went to attempts that were thrown away.
- `.orquestra/project.json` takes `language` (the language of the plan and of the commit subjects; without it, the language of the request) and `models` (a `--model` per path for each CLI, so the short path can use a smaller model).

### Changed

- A step that ran out of turns gets twice the turns on the next attempt, also after a resume, up to 40, and the turn cap grows with the files and references of the step. Before, every retry hit the same cap.
- The pull request goes into the branch the job started from when the starting commit is not in `baseBranch` yet, so it never carries commits that are not the job's.
- The full step title is kept and given to the worker; before, it was cut at 200 characters in the middle of a word. The worker's summary of what it changed goes in the commit body and the PR.
- A checkout moved to another branch in the middle of a step now stops the job with that reason, and discards nothing. Before, it was reported as a commit the orchestrator did not create.
- Before an attempt is discarded, its files are copied to `.orquestra/jobs/<id>.runs/` (except files on the deny list): the working tree is the one you edit in. Only one job at a time uses the working tree (`.git/orquestra.lock`).
- A job whose branch was deleted after steps were committed on it stops instead of recreating the branch and redoing the steps.
- A repair may change only the files of the plan, and `.orquestra/` is always on the deny list: no model can delete the test or swap the test command it is judged by. With Claude, the deny list also becomes `Read(...)` and `Edit(...)` permission rules, so a secret is not even read.
- Only a model call that failed can be quota, and the Codex output kept for that check leaves out what its commands printed. Before, an answer or a `grep` that quoted a limit text blocked the model.
- A red test or a short check that leaves files in the working tree stops the job before a repair or the next step would commit them.
- Opening the PR of a job that already passed no longer needs a clean tree or switches your checkout.
- Confirming a plan with a dirty working tree saves nothing, so the plan can still change or be dropped; before, the job was marked confirmed and could no longer be replanned or dropped. A `--pr` that `gh` cannot open no longer sticks to the job.
- Files that change while the read-only planner reads the project are reported as probably yours, instead of telling you to revert what the planner "edited".
- A step with no listed files tells the worker it may edit any file outside the deny list (it used to read "none listed").
- Locks are created atomically and a stale one is retaken safely; on Windows, the tab removes the lock files of a CLI it stopped by force.
- `.git/` is out of the models' reach: a write into the git config or hooks (including `config.worktree` and a `core.hooksPath` folder) stops the job with its own code before git runs again, and discards nothing; a hook inside the working tree that `git status` shows follows the step's files instead. Stop also kills what a model left running in the background after it exited. A finished test is no longer held to a timeout by a background process it started; the PR leaves only from the commit that passed the test; confirming after a commit on top of the base grows the branch from it; a repair stopped halfway can be resumed discarding its leftovers; a freshly created `.orquestra/project.json` gets a hint to commit it; in development the tab runs whichever CLI was built last.
- While a command runs, the tab updates only the live log, so what you type (including accents typed with dead keys) is not rebuilt with every log line.
- In the tab, **Plan without answering** and **Try again** stop at the new plan for you to review; they no longer confirm it on their own. A plan made again after the checkout moved starts from the commit checked out now. With the workspace folder inside a repository, the tab reads the jobs at the repository root, where the CLI writes them. A `.cmd` in `claudeCodeLauncher.orchestrator.cliPath` runs on Windows.
- In the tab, the typed request leaves the box only once a job was created from it, and the draft survives closing the view, also while the CLI is still running: a request that became a job while the view was hidden does not come back to be planned twice. The model picker is the model of the job (it plans and runs the steps), and **Open a PR at the end** is on each plan card; unchecking it on a job that had already asked for a PR now really drops it (`orquestra resume --no-pr`).
- **Ask for changes** that yields no new plan (quota, no model ready, an invalid plan) says the plan shown is the previous one and keeps your text in the box; before, the old plan showed up as ready, with the hint to resume. The change also leaves the conversation, the previous plan keeps the commit it was made on and its base test, and `orquestra replan` exits with 1 and says so.
- The tab no longer offers to skip the only step left in the plan (the CLI refuses it); it points to **Archive**. A step already at the 40-turn ceiling is no longer offered "more turns".
- The orchestrator's own git commands (switch, commit, reset) run no hooks, so a hook a model wrote in the working tree never runs outside its sandbox. Step commits skip the project's `pre-commit` and `commit-msg` too; the push still runs your `pre-push`. Resuming from another branch uses the `.orquestra/project.json` of the job branch. A command killed at its timeout is no longer held by a process that left its group. A repair after a step with no listed files is told it may edit any file, as the runner already allowed. `deny` entries written as `./path`, `/path` or `folder/` now match, `{a,b}` and `[abc]` are refused instead of guarding nothing, and timeouts above one day are refused (Node would fire them at once).
- More `.git/config` keys count as a change by a model: `core.worktree`, `core.sshCommand`, `diff.external`, the `uploadpack` and `receivepack` commands and the URL of a remote, `credential.*`, `gpg.*` and `url.*`. Keys that run nothing, such as branch metadata from the editor or `gh-resolved` from `gh`, no longer stop the job, and husky rewriting its hooks with the same text is not a change. A secret renamed to an allowed name in the branch still keeps the PR from leaving, and so does a step that edited a tracked hook.
- A short check that undoes the worker's change is an attempt with no change (`no_change`), not a crash on an empty commit. A planner that fails twice without a plan stops as a planner failure, not as an invalid plan. `list` leaves skipped steps out of the total, so a job with a skipped step also reaches the end. A base test stopped halfway runs again on confirm, and what it left behind is not blamed on you. On Linux, a lock whose pid now belongs to another program is taken over.

### Internal

- `orchestrator/`: the `orquestra` CLI, with its own tests (`npm run test:orchestrator`) and fake `claude`, `codex` and `gh` binaries, so no test spends quota.
- The subject of a step's commit is at most 72 characters, cut at the last whole word, and the full title goes in the body. The planner is asked for titles of that size.
- The package test checks that the `.vsix` carries `dist/orchestrator/cli.js`, that the CLI runs without `node_modules` and that the orchestrator source stays out.
- Orchestrator tests: 45 new ones in `orchestrator/test/` (`flow-edges`, `modules` and `platform`) for the paths that stop a job, every `project.json` field, processes and timeouts, binary lookup, Windows command lines (simulated) and the `[y/N]` question in a real terminal. `test/orchestra-contract.test.js` runs the packaged CLI through whole jobs that the tab's code then reads. In `--vsix` mode, the host test runs the installed CLI on the editor's Electron (Node 20.16 in VS Code 1.94).
- Orchestrator tests: 78 more in `orchestrator/test/` (`adapters`, `guards` and `plan-flow`, 172 in all) for the plan conversation, turns, models per path, the base test, the progress stream, `.git` out of reach, the locks and the PR base. `test/orchestra-page.test.js` runs the tab's page on a minimal DOM to check when a request or an answer leaves its box, and `test/orchestra.test.js` covers the new buttons and stop codes.
- New orchestrator modules: `src/text.ts` (cuts at a whole word for commit subjects, PR titles and status lines) and `src/providers/progress.ts` (the progress lines of a model call, at most 200 per call).
- The tab's message when the CLI is not found no longer asks you to build the orchestrator or run `npm link`: the CLI comes with the extension, so it points to the setting instead.
- Documentation: an Orchestrator section in the READMEs, in `docs/REFERENCE.md` and in `docs/VERIFICATION.md`, and the commands, Node version and tests in `orchestrator/README.md`.

## 1.3.1 — 2026-12-09

### Changed

- The **New conversation** button of the launcher view starts the conversation in the official sidebar instead of a tab. It never replaces the conversation of an open tab and does not change `claudeCode.preferredLocation`.
- **Accept all** records every file in a single write: hundreds of files take a moment instead of tens of seconds.
- The confirmation to reject names the files marked as changed by a command, since what you or another program saved during the response also shows up that way.

### Fixed

- **Command capture:** a file that already existed but was not in the initial list (over 5,000 files, a slow disk, a `.gitignore` changed during the turn) was recorded as created by Claude, and rejecting it sent it to the trash. Untouched files are now left out, and in doubt the "before" is unknown.
- **Command capture:** an edit made by another conversation in the same project, or with the path spelled differently (`c:\` and `C:/`), was recorded again as a command.
- **Command capture:** a copy left half-written by a full disk or an interrupted hook blocked the capture of every later turn.
- Deciding the last hunk of a file whose final newline or line endings also changed left the file pending with nothing to review.
- With more than 400 entries, the change log was pruned, and the capture paused, on every new edit. It now goes down to 300 at once.
- Saving Claude's settings from the launcher keeps the file's permissions and a symbolic link.
- Reading small data files no longer allocates up to 128 MB.

## 1.3.0 — 2026-11-25

### Added

- Setting `claudeCodeLauncher.showStatusBarItem` (on by default) to hide the **Claude** item in the status bar.
- Changelog, reference and verification in English (`CHANGELOG.md`, `docs/REFERENCE.md` and `docs/VERIFICATION.md`). The Portuguese versions are in `CHANGELOG.pt-BR.md`, `docs/REFERENCIA.md` and `docs/VERIFICACAO.md`.

### Changed

- **Command capture:** the `.gitignore` files of every folder in the project now apply, not only the root one, with git's rules: negations (`!`), character classes (`[abc]`), folder-only patterns (`dir/`) and the last matching rule deciding. In monorepos, the build output of subprojects no longer shows up as changed by a command or uses up the 5,000-file limit. A pattern like `dist/` now applies only to folders, as in git; before, it also ignored a file named `dist`.
- The extension ships as a single file (`dist/extension.js`, built by esbuild) instead of one module per source file, which shortens activation. The VSIX no longer carries the 36 modules of `out/`.
- The list of conversations used to recognize the focused chat tab is reused across tab switches until a transcript changes (or for at most 30 s), instead of being read again on every switch.

### Internal

- `change-metadata.ts` (explanation and request read from the transcript), `review-resource.ts` (reading and writing the reviewed files) and `review-report.ts` (the notification with a decision's result) were split out of `ChangesController`. `changes-time.js` (dates) and `changes-diff.js` (diff lines) were split out of `media/changes.js`.
- `extension.ts`: one tab-change listener instead of two, and comments back on the functions they describe.
- Two timing-dependent tests sometimes failed on a loaded machine: the exit-with-error-after-the-report case (`host-runner.test.js`), whose grace period equaled the exit delay, and the tab switch (`catalogs.test.js`), which waited 300 ms for a 250 ms refresh plus disk reads. They now have headroom and wait for the condition.
- New tests for the `.gitignore` rules and for nested `.gitignore` files in `hook-turn.test.js`.
- The `lifecycle` contract instantiates the controller and the launcher view from the installed bundle (`dist/extension.js`) instead of the `out/` modules, which no longer ship.

## 1.2.9 — 2026-11-22

### Added

- **Command capture.** What terminal commands, MCP tools and generators change enters the review as **Changed by a command** (or **Created by a command**), with before and after, and can be accepted, rejected and undone like any edit. With the change log on, the launcher also installs handlers on `UserPromptSubmit`, which notes the project state and keeps copies of the text files, and on `Stop`, which compares and records what changed and was not explained by a captured edit. The request and the explanation come from the turn's last terminal call in the transcript. Left out: `.git`, `node_modules`, `.claude`, the root `.gitignore`, the privacy exclusions and binaries. Limits are 5,000 files, 4 s of walking and 200 changes per turn, and the copies use at most half of the budget and 2,000 files. New setting `claudeCodeLauncher.captureCommandChanges` (on by default); installations with the change log on get the new handlers through the automatic repair. With the capture configured, the terminal command notice no longer appears.
- **Permissions and Hooks tabs.** Permissions lists the `allow`/`ask`/`deny` rules from the local, project, user and organization `settings.json`, with the `defaultMode` and the rule overridden by a stronger type; it creates and removes rules in the first three. Hooks lists each handler with event, matcher, type and command without apparent secrets, and marks the launcher's own. Commands **Show Permissions** and **Show Hooks**.
- **Accept or reject the hunk at the cursor**, with `Alt+Shift+Y` and `Alt+Shift+N` (`Ctrl+Alt+Y` and `Ctrl+Alt+N` on macOS).
- **Accept request**, next to **Undo request**, for the files whose changes all came from that request.
- **Copy changes summary**: Markdown of the visible changes, grouped by request, with file, action, lines, state and Claude's explanation, ready for a PR description.
- Screenshots and GIF in the README, generated from the real view pages by `scripts/screenshots.cjs`.

### Changed

- **Remote windows.** The manifest declares `extensionKind: ["workspace"]`, the same place the official extension runs. In a remote window, **Reveal in file manager** reveals in the Explorer or copies the path, the capture diagnostics report the environment, and the lack of a trash (common in containers) stops the rejection of a created file with the reason `trashUnavailable`, without deleting permanently. The remote behavior is documented in `docs/REFERENCIA.md`; WSL, SSH and dev containers have no automated test.
- The tab bar of the launcher view became more compact so that seven tabs fit in the narrow sidebar.

### Fixed

- The hunk label in the diff ("linhas 3–9 (7 linhas)") stayed in Portuguese with the interface in English.
- **Cursor: the chat opened inside the Explorer.** Cursor rejects secondary sidebar containers, and the official extension's sidebar view ends up in the Explorer, next to Outline and Timeline. The **Claude** status bar item and the **Open chat in sidebar** command called that sidebar and also wrote `claudeCode.preferredLocation: "sidebar"`, so the official **✻ Claude Code** button also started opening in the Explorer. When the sidebar view exists but its container does not, the launcher shows the chat tab already open or opens a new one, and does not change the preference. In VS Code, and in versions before 1.106 (where the official extension uses the Activity Bar), nothing changes.

### Internal

- Hook: `runTurn` (phases `turn-start` and `turn-end`), `putBlob` shared with the per-edit capture, and precompiled globs. The hook writes nothing to its output, because `UserPromptSubmit` output would go to Claude.
- `hooks.ts` describes the handlers by event, phase and matcher; `inspectHookConfiguration` also reports `turn`. The full cleanup recognizes `turns/` and `turn-blobs/`, and maintenance collects turn manifests older than 7 days.
- New modules: `settings-catalog.ts` (permissions and hooks, with no editor dependency) and `remote.ts`.
- New tests: `hook-turn.test.js`, `turn-capture.test.js`, `review-conveniences.test.js`, `remote.test.js`, turn handler configuration in `hooks-config.test.js`, permissions and hooks in `catalogs.test.js` and the cursor shortcut in `inline.test.js`. The suite also passed in a `node:22-bookworm-slim` container with an unprivileged user.

## 1.2.0 — 2026-11-22

### Added

- **English interface.** The interface follows the editor's language: Portuguese when the editor is in Portuguese, English otherwise. The new setting `claudeCodeLauncher.language` (`auto`, `en`, `pt-br`) pins the language; with the editor in English, use `pt-br` to keep the interface as before. Command and setting titles come from `package.nls.json` (English) and `package.nls.pt-br.json`.
- **Getting started walkthrough**, with five steps that check themselves off: install Claude Code, open the folder, turn on the change log, start a new conversation and review. Command **Open the Walkthrough**, also in the `…` menu of the launcher view and in the invitation to turn on the change log.
- With the change log on and no hook event observed, the **Changes** panel shows **Change log on: start a new conversation**, with a **New conversation** button, instead of "No changes yet".
- **Terminal command notice.** The panel reads from the transcript the Bash and PowerShell commands Claude ran in the focused conversation (or in the conversations with pending changes) and warns when one of them may have changed files outside the capture, with the program names and a **Check in source control** shortcut. Recognized read-only commands do not count. Nothing new is installed in the hooks and the command text is not shown.
- **Multi-root workspaces** in the **Skills**, **Rules**, **Agents** and **MCP** tabs: the project sources are read from each local folder, each item shows its folder, and creating in the project asks which folder. Approving or rejecting a server from `.mcp.json` writes to its folder. With a single folder, nothing changes.
- Weekly workflow **Compatibility with latest editor and Claude Code** (`.github/workflows/compat.yml`): installs the VSIX and runs the hook journey and the `official` contract on the latest stable VS Code, with the current version of the official extension (`scripts/install-official-extension.cjs`).

### Changed

- Short README, in English, for the Marketplace page, with the Portuguese version in `README.pt-BR.md`. The full detail moved to `docs/REFERENCIA.md`.

### Internal

- `typecheck` now also checks the hook (`tsconfig.hooks.json`) and the view pages (`tsconfig.webview.json`), and `lint` covers `hooks/` and `media/`. A hook path that TypeScript did not see as a return got an explicit `return`, with no behavior change.
- `capture-setup.ts` (capture script, policy and handlers), `housekeeping.ts` (retention and collection) and `owned-file.ts` (atomic writes of the launcher's own data) were split out of `ChangesController`.
- Translation: `src/i18n.ts` and `media/l10n.js`, a dictionary in `l10n/en.json` and `scripts/l10n-check.cjs`, which lists untranslated phrases. The page receives `actionKind` so it does not depend on the translated action label.
- New tests: `test/l10n.test.js`, `test/shell-activity.test.js`, multi-root in `catalogs.test.js` and `skills.test.js`, and the panel rendered in English in `review-ui.test.js`.

## 1.1.0 — 2026-11-21

### Added

- **Rules**, **Agents** and **MCP** tabs in the launcher view, in the format of the **Skills** tab: search, source filters, creation and actions on each row.
  - **Rules:** `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/**/*.md` in the project and the global equivalents, plus the organization-managed `CLAUDE.md` (read-only). Shows the `paths` globs, enables and disables through `.md.disabled`, creates rules with optional `paths` and deletes to the trash.
  - **Agents:** `.claude/agents/` in the project and global, including subfolders. Shows `name`, description and `model`, marks a global agent overridden by a project agent with the same name, and enables, disables, creates and deletes like rules.
  - **MCP:** local, project (`.mcp.json`), user and organization servers, with transport, command or URL without apparent secrets, state (active, pending, rejected, disabled through `/mcp`, with error) and priority between scopes. For project servers, approves or rejects in `.claude/settings.local.json`, creates and removes in `.mcp.json`. `~/.claude.json` is only read, never written.
- Commands **Show Rules**, **Show Agents** and **Show MCP Servers**.

### Fixed

- The **Show Skills** and **Show Conversations and Changes** commands, from the palette, only hid or showed the **Changes** view: the launcher view stayed on the previous tab. Now it switches tabs too.
- **Skills:** the skill name was centered in the row and a long name was not truncated with an ellipsis.

### Internal

- Frontmatter moved to `src/frontmatter.ts`, shared by skills, rules and agents; `parseFrontmatter` is still exported by `skills.ts` with the same behavior.
- Tab switching (context `claudeCodeLauncher.panel`) moved from `skills-view.ts` to `catalog-view.ts`. The **Changes** view is visible when the context is absent or equal to `chats`.
- `multi-window` contract on macOS: the report passed, but the runner sent SIGTERM 500 ms later, while VS Code was still quitting by itself (the driver runs `workbench.action.quit`), and Electron aborted with SIGABRT. The runner now waits up to 10 s for the editor's own exit before terminating it. SIGABRT exits still fail. A test in `host-runner.test.js` reproduces the failure with the old wait.
- 18 new tests in `test/catalogs.test.js`, covering reading, conditional writing, the `paths` formats, secret hiding and the view controller with a simulated editor.

## 1.0.0 — 2026-11-20

First stable version. There is no new functionality compared with 0.13.1: this version closes what already existed, fixes the problems found in review and defines what is compatible within the 1.x series.

### Compatibility commitment (1.x)

Within the 1.x series, a new version does not remove or change the meaning of:

- the `claude-code-launcher.*` command IDs and the documented shortcuts;
- the `claudeCodeLauncher.*` settings, their accepted values and defaults;
- the versioned formats in `.claude/launcher-changes/` (`review-state.v1.json`, `review-blobs/v1/`, `purge-state.v1.json`, `capture-diagnostics/v2/`, `log.jsonl`, `meta.json` and `status.json`). A 1.x version reads the data written by any earlier 1.x version. When a format has to change, the new version migrates the data and keeps a backup in `review-migration-backups/`, and the changelog says whether downgrading is still possible;
- the `SKILL.md.disabled` convention used to disable skills.

Incompatible changes to these points only come in a 2.0.0 version. The look of the panels, the message texts and the unversioned internal files (`active/`, `pending/`, `completed/`, locks) are not part of the commitment.

### Identifier change: read before updating

The extension is now called **Launcher for Claude Code**, with the identifier `KauanDeveloper.launcher-for-claude-code`. The name `claude-code-launcher` (and the display name "Claude Code Launcher") already belongs to another, unrelated extension on the Visual Studio Marketplace. The publisher also changed, from `kauan` to `KauanDeveloper`. The editor treats 1.0.0 as a **different** extension from 0.x:

- Uninstall the previous version before installing 1.0.0: `kauan.claude-code-launcher` (up to 0.13.0) or `KauanDeveloper.claude-code-launcher` (local 0.13.1 package). Two versions writing to the same project are not supported.
- Commands, settings, the container and the view keep the IDs `claude-code-launcher.*` and `claudeCodeLauncher.*`; only the displayed name changes to **Launcher for Claude Code**, including the command category in the palette.
- The data in `.claude/launcher-changes/`, the hooks and the `claudeCodeLauncher.*` settings still apply, because they do not depend on the identifier. A legacy hook written to the old identifier's `globalStorage` is still recognized as the launcher's.
- Not carried over to 1.0.0, because the editor stores them per identifier: the **Undo last rejection** stack and the record of opening preferences set by editor group management. Before updating, finish pending undos and, if `claudeCodeLauncher.manageEditorGroups` is on, turn it off in the old version so it restores your original preferences.

### Fixed

- The host tests looked for the extension by the old identifier and failed on every system after the publisher change. They now read the identifier from `package.json`.
- **Skills:** a description with a backslash produced a `SKILL.md` with invalid YAML (for example, `C:\temp` became the escape sequence `\t`). Backslashes, quotes and control characters are now escaped or replaced.
- **Skills:** a `SKILL.md` saved with a BOM had its name and description ignored.
- **Skills:** the global folder ignored `CLAUDE_CONFIG_DIR`, which the conversation list already honored. With the variable set, global skills come from `$CLAUDE_CONFIG_DIR/skills`.
- **Skills:** enabling or disabling a skill changed outside the launcher showed a generic system error. It now explains the reason. claude.ai skills are also refused at the disk layer, not only in the interface.
- **Changes per conversation:** the panel could hide the changes of the conversation in use. Three cases were reproduced with the real code:
  - The official tab shows the generated title before the transcript records it. When that short title matched an old conversation's, the panel filtered by the old one and hid the current one.
  - In the sidebar chat, which is not a tab, the focus stayed stuck on the last tab used and the sidebar's changes disappeared.
  - Titles longer than 25 characters, which the tab truncates to 24 + "…", were never recognized, and the filter turned off without notice.

  Now the conversation is compared with every title it has had, including the first message, taking the tab's truncation into account, and is identified again when the transcript changes. With the filter on, only changes from conversations that another open tab identified stay hidden. Pending changes without an owner stay visible, with a notice, and with no chat tab the panel shows everything.
- **Changes per conversation:** with two or more conversations with the same title, the panel picked the most recent and hid the others' changes. It now shows all of them and says at the top how many conversations have that title.
- **Conversations:** the open-conversation mark used the same exact title comparison and failed for titles truncated by the tab.
- The README link to `docs/VERIFICACAO.md` pointed to a file ignored by Git, which never reached the repository. The file is now versioned; the rest of `docs/` stays local.

### Added

- Linux verification recorded in `docs/VERIFICACAO.md`: host test on VS Code 1.147.0 and Cursor 3.30.14, and the `multi-window`, `lifecycle` and `official` contracts (Claude Code 2.1.329).
- Release workflow (`.github/workflows/release.yml`): when a `vX.Y.Z` tag is pushed, checks that the tag matches `package.json` and the changelog, repeats the validations and the host test, builds and verifies the VSIX, and publishes it to the Visual Studio Marketplace and Open VSX (when the `VSCE_PAT` and `OVSX_PAT` secrets exist) and to a GitHub release.
- Manifest with `homepage`, `bugs` and `galleryBanner` for the Marketplace page.

### Internal

- Skills tests expanded from 1 to 15, covering the view controller with a simulated editor: ids that did not come from the listing are ignored, claude.ai skills are not toggled or deleted, deleting requires confirmation and uses the trash, creating respects the scope and never overwrites.
- The host tests on Windows failed after passing: the runner terminates only the editor's main process, and Electron's helper processes kept the temporary directory locked (`EBUSY`). Removal now retries with increasing waits and, if the directory stays locked, says which folder was left without changing the test result.
- Test of the real controller for the legacy hook in the old identifier's `globalStorage`; without the fix, **Turn On Change Log** stayed blocked with `ambiguousHookOwnership`.
- End-to-end test of the per-conversation filter (`test/chat-scope.test.js`): real `extension.js` and `ChangesController`, with tabs and transcripts simulated according to the behavior of the official extension 2.1.329.
- Matching between tab and conversation moved from `extension.ts` to `matchChatSessions` in `logic.ts`, with its own tests, and the panel notice got an interface test.

## 0.13.1 — 2026-11-20

### Changed

- New icon: a terracotta chat bubble with the `>_` prompt and a spark, in a color version (marketplace) and a monochrome one (sidebar).
- The extension's categories now include **AI**.
- The README got a summary and a step-by-step guide at the top. The verification details moved to `docs/VERIFICACAO.md`.
- Constants and utilities independent of the changes controller moved to `changes-support.ts`, with no behavior change.

## 0.13.0 — 2026-11-20

### Added

- The **Changes** panel now shows only the files of the focused conversation. When you switch conversations, the list follows. A notice at the top says which conversation is shown, and **See all** also shows the other conversations'. With no identified conversation (for example, a new conversation still without messages), the panel shows everything.

## 0.12.5 — 2026-11-20

The intermediate 0.12.x versions, such as 0.12.1 from the skills view commit, were not distributed; the result is consolidated in this entry.

### Added

- Skills list in the launcher panel, alternating with Conversations and Changes through a tab bar at the top of the panel, with search and **Project**, **Global** and **claude.ai** filters. Lets you open `SKILL.md`, enable or disable, create and delete (to the trash) project and global skills. Skills synced from claude.ai are read-only.

### Changed

- The launcher view is now called **Claude Code Launcher** and the separate skills view no longer exists. The **Show Skills** and **Show Conversations and Changes** commands switch tabs; **Changes** is hidden on the Skills tab. The **Open Skills List** command was removed.

## 0.11.0 — 2026-11-19

### Fixed

- Capture stopped after about ten thousand edits: each edit left a marker in `completed/` that nothing removed, until the folder exceeded the hook's inventory budget. The window that owns the review now collects markers and preparations older than 24 hours and unreferenced copies in `review-blobs/v1/`, on opening, every six hours and in **Clear Reviewed History**.
- A hook interrupted mid-run left a record in `active/` that blocked retention, **Clear Reviewed History** and **Delete All Local Review Data** forever. Maintenance now removes records proven to be orphaned.
- When closing or reloading the window, the extension waits for the review ownership to be released. Before, the next window could open the review read-only.
- Undoing the rejection of a file created by Claude recreated it with permission `0600`. The file now gets the system's default permission.
- Messages to the user showed internal codes, such as `execArgumentsNotConfirmed`. They now explain the reason.
- **Delete All Local Review Data** and **Recover Blocked Review** treated folders from virtual providers as disk paths.

### Changed

- Accepting and rejecting block the editor less: the review state no longer re-reads every content copy on each write or rewrites the state when nothing changed.
- The hook script copied to the project is checked on each panel refresh and restored when it differs from the one the extension ships.
- The panel warns when the change log is configured and the `node` command is not found on the `PATH`.
- `claudeCodeLauncher.hookExecutionMode` became a machine setting; a project's `settings.json` no longer changes it.
- On macOS, the hunk navigation shortcuts became `Ctrl+Alt+]` and `Ctrl+Alt+[`, because `Option+]` and `Option+[` type characters.
- The manifest declares limited support for virtual workspaces: review and change log require folders on the local disk.
- The panel is republished once per burst of typing in a file under review.
- A window that finds the review ownership left by a process that no longer exists offers **Recover review**, instead of relying on the user to find the command. Ownership is still never taken automatically.
- `claudeCodeLauncher.historyExcludedPatterns` patterns set in a project's `settings.json` now add to the user's; they no longer replace them.
- The activity bar container is called **Claude Code Launcher** and the conversations view **Conversations**, so they are not confused with the official extension. The extension got a listing icon, and the description says it is independent from Anthropic.

### Internal

- The code now uses the Node types (`@types/node`) instead of untyped `require`, which revealed three possibly undefined paths, now handled.
- ESLint with correctness rules (floating promises, strict equality, exhaustive `switch`) joined the project and CI.
- `noUnusedLocals`, `noImplicitReturns` and `noFallthroughCasesInSwitch` turned on; dead code removed.
- The presentation of changes moved from `changes.ts` to `changes-view.ts`, with no editor dependency.

## 0.10.0

- Per-file review results, privacy and recovery contracts.

## 0.9.0

- Capture diagnostics and an integration test of the installed VSIX.

## 0.8.0

- Fix for change capture on Windows and a new panel interface.

## 0.7.0

- History in blobs, review shared between editors and multi-folder support.

## 0.6.0

- Change review with pending changes, undo, navigation and tests.
