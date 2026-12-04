# orquestra

A local CLI that takes a request and drives Claude Code and Codex, each through the subscription login of the person running it, to a branch with a passing project test. The orchestrator owns the flow: it plans, routes each step, commits, runs the test and (from phase 4) opens the PR. The models only execute the step they are handed.

It lives outside the extension's `src/` and out of the extension's lint. Its source is not in the `.vsix`, but the extension build (`scripts/build.cjs`) bundles it with esbuild into a single file, `dist/orchestrator/cli.js`, which the `.vsix` carries. The CLI has no dependencies besides Node, and the quota texts from `fixtures/quota/` are embedded in that file, since the package does not carry the folder.

## Status: phases 0 to 6 (Claude and Codex, up to the PR, the editor tab and the plan conversation)

Done:

- Phase 0, the contract:
  - Job schema (`.orquestra/jobs/<id>.json`, kept out of git via `.git/info/exclude`) and the `orquestra/<id>-<slug>` branch.
  - One step equals one commit, tagged with `Orquestra-Job` / `Orquestra-Step` trailers. Resume reads the branch: if the commit is there, the step is done. It also reads `project.json` again once it is on the job branch, so a resume started from another branch runs with the test, the deny list and the models of the job, not with the ones of the branch it came from.
  - The commit subject is the step title, at most 72 characters. A longer title is cut at the last whole word and ends in `…`, and the full title goes in the commit body. The planner is asked for titles of that size.
  - The `Provider` interface, and a fake provider that stays in the tests.
  - Quota switch or pause, with quota wait counted apart from model time. Only a call that failed, or that delivered nothing (no readable plan, no changed file), can be quota: a useful answer that quotes a limit text is a normal answer.
  - On a quota switch during a step or repair, the next model receives the partial uncommitted diff and a note to finish the edits still in the working tree. This works in both directions, including during a fix in place. The usual file restrictions apply before handover. If no model is available, or the continuation fails, discarded edits are backed up as usual; a quota pause leaves a clean tree for resume. Reused calls count as discarded usage only if their edits are eventually discarded. Provider conversation history is not transferred.
  - A step attempt that fails the short check, or runs out of turns after it already edited files, is fixed in place: the same model gets one more call with the uncommitted diff and what is missing, and finishes it instead of starting over. Only when that call fails too is the attempt discarded and counted. Files a step changed outside its list are put back by the orchestrator (with a copy in `.runs/`), and the rest of the step goes on; the attempt fails with `outside_files` only when nothing else is left.
  - At most two repairs, then `needs_human`. A repair may change only the files of the plan (unless a step allows any file, and then its prompt says so too): deleting the test or rewriting its script is not a repair, and stops the job with `outside_files`.
  - `.git/` is always on the deny list, and a plan cannot name a path inside it: a hook or `core.fsmonitor` written there would run on the next git command. `git status` never lists `.git/`, so after every worker and repair call the runner also compares `.git/config`, the worktree's `config.worktree` and the files in the hooks folder (the one `core.hooksPath` points to, when set) with what they were before. A change stops the job with `git_touched`, before any other git command runs, and nothing is discarded. The tab offers only **Archive** for it, since resuming runs git: after checking `.git`, resume from the terminal. From `.git/config` only the keys that make git run a program, read another config or reach another place count (`core.fsmonitor`, `core.hooksPath`, `core.sshCommand`, `core.pager`, `core.editor`, `core.worktree`, `diff.external`, `remote.<name>.uploadpack` and `receivepack`, `remote.<name>.url`, `alias.*`, `filter.*`, `include*`, `credential.*`, `gpg.*`, `url.*` and the like), so the editor writing branch metadata, or `gh` writing `remote.<name>.gh-resolved`, is not a change. Hook files are compared by content, so husky rewriting `.husky/_` with the same text on `npm install` is not a change. Before a push, a branch that changes a file on the deny list in any commit (compared without rename detection, so a secret renamed to an allowed name still counts) (also one the orchestrator did not create, such as a worker commit resumed after `foreign_commit`) refuses to publish, and so does a job whose branch changed tracked hooks (the hooks folder, and for husky the folder above `_`) refuses to publish: `git push` would run them. A hook inside the working tree that `git status` shows (`core.hooksPath=.githooks`) is a file like any other: the step's files and the deny list decide; an ignored one (husky's `.husky/_`) still stops the job.
  - The orchestrator's own git commands run no hooks (`core.hooksPath` points at the null device for them): a hook the worker wrote in the tree would otherwise run outside its sandbox on the next switch, commit or reset. So the step commits also skip the project's `pre-commit` and `commit-msg`, and the project test is what judges a step. Only the push keeps the hooks, so the person's `pre-push` still runs before a PR.
  - Closing the terminal (SIGHUP) or Ctrl+Break (Windows) stops the CLI like Ctrl+C: the model and the test it started go with it.
  - A command counts as done when its main process exits: a background process that keeps the pipes open no longer turns a finished test into a timeout. At a timeout, a process that left the group (a server in its own session) no longer holds the result: two seconds after the group is killed, the command counts as timed out and its pipes are closed.
  - The PR leaves only from the commit the test passed on (`lastTest.sha`); a commit added to the branch afterwards stops it with a reason.
  - Confirming, on the same branch, after a commit on top of the base (such as the `.gitignore` fix the base test asked for) grows the branch from that commit and runs the base test again.
  - The orchestrator's own `.orquestra/` is always on the deny list, so no worker can rewrite the test command it is judged by.
  - After a red test or a passing short check, the working tree must be as clean as before: files left by the test or the check stop the job with `test_dirty` before a repair or the next step would commit them. A short check that undoes the worker's change leaves nothing to commit: the attempt fails with `no_change`, like a worker that changed no file. A planner that fails twice without delivering a plan stops with `planner_failed`, not `planner_invalid`, since there was no plan to be invalid.
  - Safety checks: dirty tree, deny list, files outside the step, files that change while the read-only planner works (reported as probably the person's, since the planner cannot write), commits the worker made itself, a checkout moved to another branch in the middle of a step, a lock against two concurrent runs of the same job, and a repository lock (`.git/orquestra.lock`) so two jobs never share the working tree. Inside one process the repository lock is reentrant. A lock file is created with its content in one step (a full temporary file linked into place), and a lock left by a dead process is deleted only by the process that holds the takeover guard (`<lock>.takeover`), and only if it still has the stale content, so a live lock is never moved and two processes never both believe they hold it. A base test stopped halfway runs again when the plan is confirmed. On Linux, a lock whose pid now belongs to a program that is not orquestra (after a crash or a container restart) is stale; elsewhere a live pid keeps the lock, and the busy message names the file to delete when no orquestra runs. On Windows, Stop kills the CLI with `taskkill /F`, which skips its cleanup, so the tab removes the lock files that name the killed process.
  - The working tree is the one the person edits in. Before an attempt is discarded (`reset --hard` and `clean -fd`), its changed files are copied to `.orquestra/jobs/<id>.runs/discarded-<n>-<label>/`, except files on the deny list, so a file saved during the step can be recovered. What the copy skips (deny list, files over 5 MB, past 200 files or 50 MB) is named in the job events, so nothing disappears silently.
- Phase 1, the Claude adapter (`src/providers/claude.ts`):
  - **How it runs:** `claude -p --output-format stream-json --verbose --max-turns N --no-session-persistence --permission-prompts none`, plus `--model <name>` when `models` sets one for the path. The prompt goes through stdin, never argv, so neither PowerShell nor `cmd.exe` re-quotes it. The stream gives one event per line while the model works: each tool call becomes a progress line on stderr (`turn 3/10 · Edit README.md`), which the tab shows live. The last line is the same `result` that `--output-format json` prints.
  - **Planner:** `--permission-mode dontAsk --tools Read,Glob,Grep`. It has no write tool at all.
  - **Worker:** `--permission-mode acceptEdits --tools Read,Edit,Write,Glob,Grep`. It gets Bash only for the patterns in `allowBash`, and `Bash(git *)` and `Bash(gh *)` are always denied.
  - **Deny list as permission rules:** every deny glob also goes to `--disallowedTools` as `Read(<glob>)`, and for the worker as `Edit(<glob>)` too, so Claude Code itself refuses to read or write a secret (its Read rules also cover Grep and Glob). The check of the changed files after the call stays. A glob with a comma, a parenthesis or a space would break the rule list and is left to that check.
  - **Startup check:** it reads `claude --version` and refuses majors other than 2.x. It then probes every flag it uses together with a fake one. The parser fails on the fake flag before any model call, so a renamed flag gets a clear refusal and costs no quota.
  - **Binary lookup:** `ORQUESTRA_CLAUDE_BIN`, then `PATH`, then `~/.local/bin`, then the binary bundled with the Claude Code extension in VS Code or Cursor (the newest version wins).
  - **Subscription only:** `ANTHROPIC_API_KEY` is removed from the worker's environment, unless `ORQUESTRA_ALLOW_API_KEY=1`. The markers of an outer Claude Code session (`CLAUDECODE` etc.) are removed too.
  - **Usage:** the tokens the CLI reports are shown in `status`, next to the local estimate. Neither one is your bill.
  - **Failed calls:** the output of every failed call is kept in `.orquestra/jobs/<id>.runs/`: the lines that are not events, the `result` line and stderr. The transcript in between, which holds the content of the files the model read, is left out. That is where a real quota message is copied from to become a fixture (see `fixtures/quota/README.md`).
  - **Turn limit:** a call that ends with `error_max_turns` is a task failure like any other, but the next attempt of the step gets twice the turns (see below).
  - **Model:** the model that wrote most in `modelUsage` is kept on the step, so `status` and the tab show which model ran it.
- `orquestra providers` reports whether each CLI and `gh` is ready, without calling a model.
- Phase 3, the Codex adapter (`src/providers/codex.ts`) and the quota texts:
  - **How it runs:** `codex exec --json --ephemeral --color never --sandbox <mode> -c approval_policy=never [--model <name>] -`. The `-` makes Codex read the prompt from stdin. The commands Codex runs and the files it changes become progress lines, from the same JSONL events.
  - **Planner:** `--sandbox read-only`. **Worker:** `--sandbox workspace-write`, which allows writes only inside the repository and has no network.
  - **On Windows:** both run with `--approve-for-me` instead (Codex refuses it together with `--sandbox` or `approval_policy`). With `approval_policy=never`, `codex exec` on Windows rejects every shell command ("blocked by policy"), so the model could not read a file and ended steps without editing anything. With `--approve-for-me`, commands run in the `workspace-write` sandbox and a request to leave it goes through Codex's automatic review instead of being refused. The planner is then not held by a read-only sandbox: files that change while it reads still stop the job.
  - **Differences from Claude:** `codex exec` has no turn limit, so `modelTimeoutSec` is the only cap on a call. Codex also cannot filter shell commands by pattern, so `allowBash` does not apply to it: its shell is limited by the sandbox instead. Nor does it take per-path read rules, so the deny list only stops the files it changes, not the ones it reads. Commits made by the worker and files outside the step are still caught and stop the job, just as with Claude.
  - **Kept output:** only the lines that are not events, the `error` and `turn.failed` events and stderr. What the commands printed (a `grep` or a test that shows a limit text) is not kept, so it is never taken for quota.
  - **Startup check:** it reads `codex --version`, then probes the flags with a fake one, as the Claude adapter does. It then runs `codex login status`. It refuses to run when Codex is not logged in, or when it is logged in with an API key instead of a ChatGPT plan.
  - **Binary lookup:** `ORQUESTRA_CODEX_BIN`, then `PATH`, then the binary bundled with the Codex extension (`openai.chatgpt-*`) in VS Code or Cursor.
  - **Subscription only:** `OPENAI_API_KEY` and `CODEX_API_KEY` are removed from the worker's environment, unless `ORQUESTRA_ALLOW_API_KEY=1`.
  - **Usage:** the tokens from the `turn.completed` events are added to `status`.
  - **Quota:** `fixtures/quota/claude/` and `fixtures/quota/codex/` hold the start of each CLI's own limit message, such as `You've hit your 5-hour limit` and `You’ve hit your usage limit.`. They come from the Claude Code 2.1.331 binary and from the Codex source code, not from a captured run (see `fixtures/quota/README.md`). Capacity errors and generic words such as `429` are still task failures.
- Phase 4, the PR (`src/pr.ts`):
  - With `--pr`, after the test passes, the orchestrator runs `git push --set-upstream <remote> <branch>` without `--force`, then `gh pr create --base <base> --head <branch> --body-file -`. The worker never runs `git` or `gh`.
  - The base is chosen when the job is created and kept in it (`prBase`): `baseBranch` when the starting commit is already in it (in `<remote>/<baseBranch>` when the remote branch is known, since that is what the PR targets; otherwise the local one), otherwise the branch the job started from. A job started on an unmerged feature branch opens its PR into that branch, never into `main` with the feature commits along. That branch must be on the remote: when it is not, the PR step stops with a reason before pushing anything. With a detached HEAD it is `baseBranch`. A job started on a local `baseBranch` that has commits not yet on the remote logs that a PR would carry them.
  - The PR title is the goal of the plan, cut at a whole word. The body lists the request, each step with its commit, model and the summary the worker gave, skipped steps, the repairs, and the test result.
  - It refuses before planning when `gh` is missing or not logged in, so no quota is spent on a PR that cannot open. The same check runs before anything is saved when `--pr` comes with `resume`: a refused `--pr` leaves the job as it was. A job that asked for the PR earlier keeps running without `gh`, and the PR waits for `resume --pr`. `resume --no-pr` drops a PR asked for earlier (a `run --pr` answered with N, a confirmation refused by a dirty tree), so the job ends when the test passes.
  - If the push or `gh` fails, the job stays `passed` with the reason in `status`. `orquestra resume <id> --pr` tries the PR again without calling a model or rerunning the test, and without switching the checkout or needing a clean tree: the push names the branch ref and `gh` gets `--head`. A PR already open for the branch is reused, never duplicated.

- Phase 5, the **Orchestrator** tab in the launcher sidebar (`src/orchestra.ts`, `src/orchestra-view.ts`, `media/orchestra.js`):
  - You type the request in the tab and pick the model of the job (it plans and runs the steps). **Plan** runs `orquestra plan --stdin`, so the text reaches the CLI through stdin, never through argv or a shell. The text leaves the box only when a job was created from it, and the draft survives closing the view.
  - The plan shows up as a card. **Confirm and run** runs `resume <id> --yes`, with `--pr` when "Open a PR at the end" is checked on that card, and with `--no-pr` when it was unchecked on a job that had asked for one. **Discard plan** runs `drop <id>`, which only works before any edit.
  - While a command runs, the tab shows the live log and a **Stop** button. Stop sends SIGTERM (`taskkill /T` on Windows). The CLI then kills the model and the test it started and exits with code 130. That includes what a model left running in the background after its own process exited, while the CLI still waits for the pipes to close. Afterwards, **Resume** or **Resume, discarding leftovers** continues the job.
  - The job cards read `.orquestra/jobs/*.json` directly and redraw when those files change. Every log goes to the **Orquestra** output channel.
  - The tab looks for the CLI in this order: the `claudeCodeLauncher.orchestrator.cliPath` setting (machine scope only, so a project cannot point it at another program), then `orchestrator/out/src/cli.js` next to the extension (development), then `dist/orchestrator/cli.js`, the copy inside the `.vsix`, then `orquestra` on `PATH` (`npm link`). The packaged copy comes before `PATH` because it is the same version as the extension, so it reads and writes the same job format. An installed extension works without any setup.
  - The extension never runs `git` or `gh` itself. Only the CLI does.

- Phase 6, the plan conversation and the stops that say what to do:
  - **Planner rules.** The planner is told how the plan is used: every step goes to a worker that sees only that step, each step is one commit and must change at least one file (no optional, review-only or "run the tests" steps), `files` lists everything the step may change, references go in `context`, the turn budget of a step, at most 10 steps, the deny list, the test command and the language. `parsePlan` enforces the step ceiling, a non-empty `doneWhen`, paths inside the repository for `files` and `context`, and step ids that cannot become options. The title is kept whole (up to 500 characters); only the commit subject is cut.
  - **Confirmation.** The plan is marked confirmed only once the run can start: with a dirty tree, confirming saves nothing, and the plan can still change or be dropped.
  - **Questions.** When the request is too vague, the planner may reply `{"questions": [...]}` (at most three, also next to an empty `steps`). The job stops with `reasonCode: "questions"`. `replan <id>` sends the answer; `resume <id>` without an answer tells the planner to plan with its best assumptions and state them in `doneWhen`.
  - **Replan.** `replan <id> "<changes>"` on a plan that was not confirmed yet keeps the old plan as `previousPlan`, adds the reply to `dialog` (the conversation that goes back to the planner), and plans again. If no new plan comes out (quota, no model ready, an invalid plan), the previous plan comes back and can still be confirmed; the change asked for leaves `dialog`, so asking again does not repeat it, and `replan` prints the status with that warning and exits with 1. The tab says the plan shown is the previous one and keeps the text in the box. After confirmation the plan cannot change. Nothing was edited yet, so when the checkout moved since the job was created, the new plan starts from the commit checked out now (`baseCommit`, `startBranch` and `prBase` follow, and the base test runs again). The same holds for `resume` of a job whose planner failed.
  - **Skip.** `skip <id> <step>` removes a step before confirmation. After confirmation it marks the step `skipped`, so it never runs; `resume <id> --skip <step>` does that and resumes. A committed step cannot be skipped, the last remaining step cannot either (the tab does not offer it, and points to Archive), and skipped steps stay out of the calibration.
  - **Turns.** The base cap of a path is 6 turns for `cheap` and 10 for `full`, or, once 8 Claude steps of that path are in `calibration.json`, the 90th percentile of the turns they really took (never lower than the fixed cap). A step that ran out of turns counts as a quarter more than it got. The turn cap of a step is that base cap, plus two per editable file after the second and one per reference (up to five). A step that ran out of turns gets twice the cap on the next attempt, also after a resume, up to 40. A planner or a repair that ran out of turns also gets twice the turns on the next try, kept on the job across a resume. At the ceiling, the reason says so and suggests splitting the step or trying the other model, and the tab no longer offers "more turns".
  - **Models.** `models` in `project.json` sets `--model` per path (`plan`, `cheap`, `full`, `repair`) for each CLI. Without it, each CLI uses its own default. The "cheap" path is fewer turns; with a model set for it, it is also a smaller model.
  - **Base test.** Right after a plan comes out, the project test runs once on the starting commit (`baselineTest` in the job). It only informs: a test that already fails is shown on the plan card. A test that leaves files in the working tree stops the job at confirmation (`test_dirty`), before a repair would commit them. `"baselineTest": false` in `project.json` turns it off.
  - **Retry notes.** The reason of a step's last failure is kept on the step (`lastFailure`) and goes back to the worker on the next attempt, also after a resume.
  - **Summaries.** The first line with content of each worker reply (after a preamble that ends with a colon) is kept as the step `summary` and goes into the commit body and the PR body.
  - **Stops with a code.** Every stop sets `reasonCode` (`questions`, `planner_invalid`, `planner_failed`, `planner_edited`, `no_provider`, `quota`, `max_turns`, `no_change`, `outside_files`, `denied_files`, `git_touched`, `check_failed`, `worker_failed`, `foreign_commit`, `checkout_changed`, `branch_missing`, `test_failed`, `test_dirty`, `setup_failed`) and, when it applies, `reasonStep`. `reason` keeps the English detail. The tab translates the code and offers the action that fits.
  - **Usage.** `budget.discardedInputTokens` and `discardedOutputTokens` count what the CLIs reported for calls whose result was thrown away: failed attempts, quota without reused edits and invalid plans. A successful quota handover keeps the original call out of discarded usage; if the continuation is discarded, both calls count.
  - **Missing branch.** A job with committed steps whose branch no longer exists stops with `branch_missing` instead of recreating the branch and redoing the steps.
  - **Archive.** `archive <id>` moves the job and its `.runs/` to `.orquestra/jobs/archive/`, for any job, and never touches its branch. `drop` stays for plans that were never confirmed.
  - **The tab** shows the questions with a reply box, **Ask for changes**, a trash icon per step before confirmation, `doneWhen`, files and references of every step, the turn caps, the base test, where the PR goes, the reported and the discarded usage, and a notification when a job finishes or stops. **Continue in chat** copies the job context and opens a new Claude Code conversation.

- Phase 7, working without you:
  - **Quota reset time.** When a limit message says when the quota comes back (`resets 3pm (America/Sao_Paulo)`, `try again in 2 hours`, `resets_at`, a Unix time after `limit reached|`), the job keeps it as `quota.<provider>.resetsAt`. A clock time without a zone is read in the machine's zone, and a time in the past or more than 31 days ahead is ignored. `status` prints it. `resume --wait` sleeps until that time plus 30 seconds, then resumes, and refuses at once when no time is known. In the tab, the card of a paused job says when the quota comes back, and with `claudeCodeLauncher.orchestrator.autoResume` on (the default) the tab resumes the job at that time once, while VS Code is open.
  - **Cross review** (`"review": true`). After a green test, the other model (the one that did not write most of the steps; the same one when it is the only one ready) reviews the branch read-only and replies `{"approved":true}` or a list of at most 5 problems. Problems become one repair, inside the files of the plan, and the test runs again; there are at most 2 reviews per job and the repairs count toward `maxRepairCycles`. Problems left with no repair to spare do not fail the job: it ends `passed`, the card and `status` list them, and an automatic PR waits for `resume <id> --pr`. A reviewer that edits files is ignored and its edits discarded with a copy; quota or an unreadable reply skips the review with a note. A PR made after a review of the tested commit carries a `## Review` section.
  - **A git worktree per job** (`"worktree": true`). The job runs in its own worktree, under `~/.orquestra/worktrees/<repo>-<hash>/<id>`, so your checkout is never switched and your uncommitted edits do not block it. Jobs, locks and the backup copies stay in your repository's `.orquestra/`, and the repository lock still runs one job at a time. `setup` (such as `npm ci`) runs in a new worktree before the base test; a setup that fails, or that leaves files git sees, stops the job with `setup_failed`. The worktree is removed when the job passes or opens its PR, and on `drop` or `archive`. The card shows its folder, with a button that opens it in a new window.

Not yet:

- Quota texts captured from real runs, to confirm the ones taken from the CLIs.

## Use

```
npm run test:orchestrator          # from the repository root
cd orchestrator && npm run build   # builds out/src/cli.js
node orchestrator/out/src/cli.js plan "<request>"
npm run compile                    # from the root: also builds dist/orchestrator/cli.js, the copy in the .vsix
```

```
orquestra providers [--json]
orquestra plan "<request>" [--provider claude|codex] [--context <file>]...
orquestra replan <id> "<answers or changes>" [--context <file>]...
orquestra run "<request>" [--yes] [--pr] [--provider claude|codex] [--context <file>]...
orquestra status [id] [--json]
orquestra resume [id] [--yes] [--discard] [--pr | --no-pr] [--provider claude|codex] [--skip <step>] [--wait]
orquestra skip <id> <step>
orquestra list [--json]
orquestra drop <id>
orquestra archive <id>
```

- `--stdin` makes `plan` and `run` read the request, and `replan` the reply, from standard input instead of the arguments. The tab always uses it, so long text, quotes and line breaks reach the planner intact.
- `--context <file>` attaches a file the planner reads before planning (specs, examples, notes); repeat it for more files, up to 10 per job. A file of the repository goes by its path: the planner reads it and lists it in the `context` of the steps that need it. A text file from outside the repository goes in full into the planner prompt (up to 60,000 characters each, 120,000 in all), since the models only read inside the repository; the planner is told to copy into `doneWhen` what the steps need from it. Files on the deny list, inside `.git` and binary files from outside are refused before any job is created. `replan --context` adds files to a plan that is not confirmed yet. In the tab, **Attach files** opens the file picker; the page only sees the names.
- `resume --provider` changes the preferred model of the job from there on. `resume --skip <step>` skips a step that was not committed, then resumes. `resume --no-pr` drops a pull request the job asked for before. `resume --wait` on a job paused by quota waits until the time the limit message gave, then resumes.
- `--json` prints machine-readable output for `providers`, `list` and `status`.
- `resume --discard` drops uncommitted leftovers from an interrupted step. It only works while you are on the job's own branch.
- `drop <id>` deletes a job whose plan was never confirmed, with its `.runs/` folder. A job that already started editing cannot be dropped: archive it instead.
- Without `--yes`, `run` and `resume` show the plan and ask `Start editing with this plan? [y/N]` in a terminal. Only `y` or `yes` starts. Without a terminal, the plan is saved and nothing is edited.
- Exit codes: `0` finished (or plan saved), `1` stopped or an error, `2` unknown command, `3` dirty working tree, `130` stopped by a signal.

## Node

The packaged copy (`dist/orchestrator/cli.js`) is built for Node 20 and tested on the Node 20.16 of the VS Code 1.94 Electron, which the tab uses when there is no `node` on `PATH`. Building and testing from this folder needs Node 22 or later, as `package.json` says and as the rest of the repository does.

## `.orquestra/project.json` (committed)

```json
{
  "test": "npm test",
  "check": "npm run typecheck",
  "baseBranch": "main",
  "maxRepairCycles": 2,
  "testTimeoutSec": 900,
  "modelTimeoutSec": 1800,
  "allowBash": ["npm test -- *"],
  "defaultProvider": "claude",
  "deny": ["**/.env", "**/*.pem", "**/*credential*"],
  "remote": "origin",
  "prDraft": false,
  "language": "English",
  "models": { "claude": { "plan": "opus", "cheap": "haiku" }, "codex": { "full": "gpt-5-codex" } },
  "baselineTest": true,
  "review": true,
  "worktree": false,
  "setup": "npm ci"
}
```

- A string command runs through the system shell. A list runs directly, without re-quoting.
- `deny` adds to the built-in secret list and cannot remove entries from it. Each entry is one pattern with `*`, `**` and `?` (`{a,b}` and `[abc]` are refused: the check of the changed files would take them as literal text and leave the secret unguarded). Paths are taken from the repository root: a leading `./` or `/` is dropped, `\` becomes `/`, and a folder (`keys/`) covers everything inside it.
- `testTimeoutSec` and `modelTimeoutSec` are whole seconds, from 1 to 86400 (a day).
- `maxRepairCycles` is capped at 2.
- `allowBash` lists the commands the Claude worker may run to look at one error. It cannot include `git` or `gh`, nor commas or parentheses, which would break the permission rule each pattern becomes. Leave it empty and the Claude worker has no shell. It does not apply to Codex (see above).
- `remote` is where `--pr` pushes the branch. `prDraft: true` opens the PR as a draft.
- `language` is the language of the goal, the step titles (and so of the commit subjects) and `doneWhen`. Without it, the planner writes in the language of the request. Set it when the repository commits in one language and requests come in another.
- `models` gives `--model` per path (`plan`, `cheap`, `full`, `repair`) for `claude` and `codex`. A name never starts with `-`. Leave it out and each CLI uses its default model.
- `baselineTest` (default `true`) runs the project test once on the starting commit after planning. Turn it off for a test that takes too long to run twice.
- `review` (default `false`; **Create** in the tab writes `true`) has the other model review the branch after a green test (see phase 7).
- `worktree` (default `false`) runs each job in its own git worktree. `setup` is the command that prepares a new worktree (install the dependencies), a string or a list like the test command; it runs only in worktree mode.

Calibration lives in `~/.orquestra/calibration.json`, or `$ORQUESTRA_HOME`.

## Tests

`npm run test:orchestrator` builds the CLI and runs every test in `test/`. No test calls a real model, logs in or uses the network: `test-bin/` holds fake `claude`, `codex` and `gh` binaries, and every push goes to a bare repository in a temporary folder.

| File | What it covers |
| --- | --- |
| `units.test.ts` | Calibration, router, quota texts, packet budget, planner JSON, `project.json` defaults, job times, commit message |
| `runner.test.ts` | Phase 0 with the fake provider: quota handover, pause and resume, repairs, invalid plans, denied files, worker commits, files outside the step, lock |
| `quota-handoff.test.ts` | Partial edits in both directions for steps and repairs, tracked/new/deleted files, unavailable or failing continuation, backup and usage accounting, file restrictions before handover |
| `flow-edges.test.ts` | Short check, a worker that changes nothing, a provider that throws, a planner that edits, quota while planning or repairing, a repair that touches a denied file or commits, repairs with no change, `maxRepairCycles: 0`, a test that hangs, `resume --discard`, dirty trees |
| `claude.test.ts` | Claude adapter: arguments, output parsing, environment, version and flag probe, the CLI end to end |
| `codex-pr.test.ts` | Codex adapter and phase 4: push, PR text, reused PR, failed `gh`, missing login or remote |
| `attach.test.ts` | `--context`: repository and outside files, what is refused (deny list, `.git`, binary, too large, missing, too many), the planner prompt, a reply that adds files |
| `reset.test.ts` | Reading when the quota comes back: Unix time, `resets_at`, `resets_in_seconds`, durations, clock times with and without a zone or a date, daylight saving, times in the past or too far ahead; the job keeps it and `status` shows it |
| `review.test.ts` | The review reply read strictly, the other model reviewing read-only and approving, problems that become a repair and a second review, problems left that hold the PR, no other model, quota or an unreadable reply never stopping the job, no call with `review` off |
| `worktree.test.ts` | A job in its own worktree with your checkout untouched and your edits not blocking it, the worktree removed at the end, `setup` run once, a failing setup or one that leaves files stopping with `setup_failed` and resume trying again, the worktree taken away on `drop` and `archive`, an uncommitted `project.json` still stopping a new job |
| `ui.test.ts` | What the tab uses: `--stdin`, `--json`, `drop`, Stop (SIGTERM kills the model too) |
| `modules.test.ts` | Validation of every `project.json` field (timeout limits, deny entries written as a path from the root or as a folder), processes (no shell for lists, timeout kills the whole group, spawn errors), binary lookup in `PATH` and editor extensions, job store and stale locks, Codex output noise, `status` text, CLI usage errors |
| `plan-flow.test.ts` | Questions and the reply, plan without answering, replan from the previous plan, skip before and after confirmation, twice the turns after a turn limit, turns per file and reference, a model per path, the worker summary in the commit and the PR, a whole long title, progress in the log, the base test and a test that leaves files, a checkout moved in the middle of a step, the copy of what is discarded (and no copy of a secret), the repository lock, a deleted branch, the PR base, archive |
| `guards.test.ts` | `.git` out of reach, a background process holding the pipes, a commit made after planning, the PR only from the tested commit, the hint for a new `project.json`, a refused `--pr` that leaves nothing behind, confirming with a dirty tree, questions kept when planning without an answer fails, the prompt of a step with no listed files, questions next to an empty `steps`, `allowBash` with a comma, `--discard` past the leftovers stop, quota only for a call that failed, Codex output without what the commands printed, a red test or a short check that leaves files, planning again after the checkout moved, a repair outside the plan, `.orquestra/` out of the worker's reach, a PR for a passed job without switching the checkout, the summary line, a character split between output chunks, a capture cut at its start, a Stop right after the model exits, a local `main` ahead of the remote, an old job without `startBranch`, hooks inside the tree, `config.worktree` and `~` in `core.hooksPath`, a replan without a new plan (in the job and in the terminal, back on its base commit), `--no-pr`, no hook run by the orchestrator but the `pre-push`, a process that left its group at a timeout, `project.json` from the job branch on resume, the repair prompt after a step with no listed files, turns doubling up to the ceiling, what the backup copy skips, a stale lock retaken under the takeover guard, a lock whose pid now belongs to another program, a base test stopped halfway, husky rewriting its hooks with the same text, git config keys that run nothing (branch metadata, `gh-resolved`) against `core.fsmonitor`, `diff.external`, `core.worktree` and an `uploadpack` command, a denied file in any commit or renamed in the branch, a planner that fails twice with no plan, skipped steps out of the `list` total, a Claude stream with no `result`, a short check that undoes the change |
| `adapters.test.ts` | Word cuts, the Claude stream (`result` line, model, transcript left out, turn limit), Claude and Codex progress, the progress ceiling, stdout lines split across chunks, the planner prompt, the planner reply (questions, step ceiling, references), `language`, `models` and `baselineTest`, the new `status` lines, and from the terminal: questions, `replan`, `skip`, `archive`, a worker out of turns with live progress |
| `platform.test.ts` | Windows, simulated with `process.platform = 'win32'` and fake `cmd.exe` and `taskkill`: the quoted `cmd.exe` line, `.exe` without `cmd.exe`, `taskkill /T /F`, `PATHEXT` lookup. The `[y/N]` question in a real terminal (Linux, through `script`) |

Outside this folder:

- `test/orchestra.test.js` and `test/orchestra-contract.test.js` (in `npm test`) cover the tab's side, and run the packaged `dist/orchestrator/cli.js` through a whole job that the tab's code then reads, including a quota stop recognized from the texts embedded in the bundle.
- `test/package/build-package.test.cjs` checks that the `.vsix` carries the CLI, that it runs without `node_modules` and that the orchestrator source stays out.
- `test/host/orchestrator.cjs` (in `npm run test:host -- --vsix …`) runs the CLI installed from the `.vsix` on the editor's own Electron, plans, runs and gets a green test, and opens the tab command.

Not covered: the real `cmd.exe` and `taskkill` outside the Windows CI, real Claude and Codex sessions, and real quota messages (see below).
