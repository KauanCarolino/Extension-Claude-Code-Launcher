# orquestra

A local CLI that takes a request and drives Claude Code and Codex, each through the subscription login of the person running it, to a branch with a passing project test. The orchestrator owns the flow: it plans, routes each step, commits, runs the test and (from phase 4) opens the PR. The models only execute the step they are handed.

It lives outside the extension's `src/` and out of the extension's lint. Its source is not in the `.vsix`, but the extension build (`scripts/build.cjs`) bundles it with esbuild into a single file, `dist/orchestrator/cli.js`, which the `.vsix` carries. The CLI has no dependencies besides Node, and the quota texts from `fixtures/quota/` are embedded in that file, since the package does not carry the folder.

## Status: phases 0 to 5 (Claude and Codex, up to the PR, and the editor tab)

Done:

- Phase 0, the contract:
  - Job schema (`.orquestra/jobs/<id>.json`, kept out of git via `.git/info/exclude`) and the `orquestra/<id>-<slug>` branch.
  - One step equals one commit, tagged with `Orquestra-Job` / `Orquestra-Step` trailers. Resume reads the branch: if the commit is there, the step is done.
  - The commit subject is the step title, at most 72 characters. A longer title is cut at the last whole word and ends in `…`, and the full title goes in the commit body. The planner is asked for titles of that size.
  - The `Provider` interface, and a fake provider that stays in the tests.
  - Quota switch or pause, with quota wait counted apart from model time.
  - At most two repairs, then `needs_human`.
  - Safety checks: dirty tree, deny list, files outside the step, commits the worker made itself, and a lock against two concurrent runs.
- Phase 1, the Claude adapter (`src/providers/claude.ts`):
  - **How it runs:** `claude -p --output-format json --max-turns N --no-session-persistence --permission-prompts none`. The prompt goes through stdin, never argv, so neither PowerShell nor `cmd.exe` re-quotes it.
  - **Planner:** `--permission-mode dontAsk --tools Read,Glob,Grep`. It has no write tool at all.
  - **Worker:** `--permission-mode acceptEdits --tools Read,Edit,Write,Glob,Grep`. It gets Bash only for the patterns in `allowBash`, and `Bash(git *)` and `Bash(gh *)` are always denied.
  - **Startup check:** it reads `claude --version` and refuses majors other than 2.x. It then probes every flag it uses together with a fake one. The parser fails on the fake flag before any model call, so a renamed flag gets a clear refusal and costs no quota.
  - **Binary lookup:** `ORQUESTRA_CLAUDE_BIN`, then `PATH`, then `~/.local/bin`, then the binary bundled with the Claude Code extension in VS Code or Cursor (the newest version wins).
  - **Subscription only:** `ANTHROPIC_API_KEY` is removed from the worker's environment, unless `ORQUESTRA_ALLOW_API_KEY=1`. The markers of an outer Claude Code session (`CLAUDECODE` etc.) are removed too.
  - **Usage:** the tokens the CLI reports are shown in `status`, next to the local estimate. Neither one is your bill.
  - **Failed calls:** the raw output of every failed call is kept in `.orquestra/jobs/<id>.runs/`. That is where a real quota message is copied from to become a fixture (see `fixtures/quota/README.md`).
- `orquestra providers` reports whether each CLI and `gh` is ready, without calling a model.
- Phase 3, the Codex adapter (`src/providers/codex.ts`) and the quota texts:
  - **How it runs:** `codex exec --json --ephemeral --color never --sandbox <mode> -c approval_policy=never -`. The `-` makes Codex read the prompt from stdin.
  - **Planner:** `--sandbox read-only`. **Worker:** `--sandbox workspace-write`, which allows writes only inside the repository and has no network.
  - **Differences from Claude:** `codex exec` has no turn limit, so `modelTimeoutSec` is the only cap on a call. Codex also cannot filter shell commands by pattern, so `allowBash` does not apply to it: its shell is limited by the sandbox instead. Commits made by the worker and files outside the step are still caught and stop the job, just as with Claude.
  - **Startup check:** it reads `codex --version`, then probes the flags with a fake one, as the Claude adapter does. It then runs `codex login status`. It refuses to run when Codex is not logged in, or when it is logged in with an API key instead of a ChatGPT plan.
  - **Binary lookup:** `ORQUESTRA_CODEX_BIN`, then `PATH`, then the binary bundled with the Codex extension (`openai.chatgpt-*`) in VS Code or Cursor.
  - **Subscription only:** `OPENAI_API_KEY` and `CODEX_API_KEY` are removed from the worker's environment, unless `ORQUESTRA_ALLOW_API_KEY=1`.
  - **Usage:** the tokens from the `turn.completed` events are added to `status`.
  - **Quota:** `fixtures/quota/claude/` and `fixtures/quota/codex/` hold the start of each CLI's own limit message, such as `You've hit your 5-hour limit` and `You’ve hit your usage limit.`. They come from the Claude Code 2.1.331 binary and from the Codex source code, not from a captured run (see `fixtures/quota/README.md`). Capacity errors and generic words such as `429` are still task failures.
- Phase 4, the PR (`src/pr.ts`):
  - With `--pr`, after the test passes, the orchestrator runs `git push --set-upstream <remote> <branch>` without `--force`, then `gh pr create --base <baseBranch> --head <branch> --body-file -`. The worker never runs `git` or `gh`.
  - The PR title is the goal of the plan. The body lists the request, each step with its commit and model, the repairs, and the test result.
  - It refuses before planning when `gh` is missing or not logged in, so no quota is spent on a PR that cannot open.
  - If the push or `gh` fails, the job stays `passed` with the reason in `status`. `orquestra resume <id> --pr` tries the PR again without calling a model or rerunning the test. A PR already open for the branch is reused, never duplicated.

- Phase 5, the **Orchestrator** tab in the launcher sidebar (`src/orchestra.ts`, `src/orchestra-view.ts`, `media/orchestra.js`):
  - You type the request in the tab and pick the planner model. **Plan** runs `orquestra plan --stdin`, so the text reaches the CLI through stdin, never through argv or a shell.
  - The plan shows up as a card. **Confirm and run** runs `resume <id> --yes`, with `--pr` when "Open a PR at the end" is checked. **Discard plan** runs `drop <id>`, which only works before any edit.
  - While a command runs, the tab shows the live log and a **Stop** button. Stop sends SIGTERM (`taskkill /T` on Windows). The CLI then kills the model and the test it started and exits with code 130. Afterwards, **Resume** or **Resume, discarding leftovers** continues the job.
  - The job cards read `.orquestra/jobs/*.json` directly and redraw when those files change. Every log goes to the **Orquestra** output channel.
  - The tab looks for the CLI in this order: the `claudeCodeLauncher.orchestrator.cliPath` setting (machine scope only, so a project cannot point it at another program), then `orchestrator/out/src/cli.js` next to the extension (development), then `dist/orchestrator/cli.js`, the copy inside the `.vsix`, then `orquestra` on `PATH` (`npm link`). The packaged copy comes before `PATH` because it is the same version as the extension, so it reads and writes the same job format. An installed extension works without any setup.
  - The extension never runs `git` or `gh` itself. Only the CLI does.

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
orquestra plan "<request>" [--provider claude|codex]
orquestra run "<request>" [--yes] [--pr] [--provider claude|codex]
orquestra status [id] [--json]
orquestra resume [id] [--yes] [--discard] [--pr]
orquestra list [--json]
orquestra drop <id>
```

- `--stdin` makes `plan` and `run` read the request from standard input instead of the arguments. The tab always uses it, so long text, quotes and line breaks reach the planner intact.
- `--json` prints machine-readable output for `providers`, `list` and `status`.
- `resume --discard` drops uncommitted leftovers from an interrupted step. It only works while you are on the job's own branch.
- `drop <id>` deletes a job whose plan was never confirmed, with its `.runs/` folder. A job that already started editing cannot be dropped: delete its branch yourself.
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
  "prDraft": false
}
```

- A string command runs through the system shell. A list runs directly, without re-quoting.
- `deny` adds to the built-in secret list and cannot remove entries from it.
- `maxRepairCycles` is capped at 2.
- `allowBash` lists the commands the Claude worker may run to look at one error. It cannot include `git` or `gh`. Leave it empty and the Claude worker has no shell. It does not apply to Codex (see above).
- `remote` is where `--pr` pushes the branch. `prDraft: true` opens the PR as a draft.

Calibration lives in `~/.orquestra/calibration.json`, or `$ORQUESTRA_HOME`.

## Tests

`npm run test:orchestrator` builds the CLI and runs every test in `test/`. No test calls a real model, logs in or uses the network: `test-bin/` holds fake `claude`, `codex` and `gh` binaries, and every push goes to a bare repository in a temporary folder.

| File | What it covers |
| --- | --- |
| `units.test.ts` | Calibration, router, quota texts, packet budget, planner JSON, `project.json` defaults, job times, commit message |
| `runner.test.ts` | Phase 0 with the fake provider: quota handover, pause and resume, repairs, invalid plans, denied files, worker commits, files outside the step, lock |
| `flow-edges.test.ts` | Short check, a worker that changes nothing, a provider that throws, a planner that edits, quota while planning or repairing, a repair that touches a denied file or commits, repairs with no change, `maxRepairCycles: 0`, a test that hangs, `resume --discard`, dirty trees |
| `claude.test.ts` | Claude adapter: arguments, output parsing, environment, version and flag probe, the CLI end to end |
| `codex-pr.test.ts` | Codex adapter and phase 4: push, PR text, reused PR, failed `gh`, missing login or remote |
| `ui.test.ts` | What the tab uses: `--stdin`, `--json`, `drop`, Stop (SIGTERM kills the model too) |
| `modules.test.ts` | Validation of every `project.json` field, processes (no shell for lists, timeout kills the whole group, spawn errors), binary lookup in `PATH` and editor extensions, job store and stale locks, Codex output noise, `status` text, CLI usage errors |
| `platform.test.ts` | Windows, simulated with `process.platform = 'win32'` and fake `cmd.exe` and `taskkill`: the quoted `cmd.exe` line, `.exe` without `cmd.exe`, `taskkill /T /F`, `PATHEXT` lookup. The `[y/N]` question in a real terminal (Linux, through `script`) |

Outside this folder:

- `test/orchestra.test.js` and `test/orchestra-contract.test.js` (in `npm test`) cover the tab's side, and run the packaged `dist/orchestrator/cli.js` through a whole job that the tab's code then reads, including a quota stop recognized from the texts embedded in the bundle.
- `test/package/build-package.test.cjs` checks that the `.vsix` carries the CLI, that it runs without `node_modules` and that the orchestrator source stays out.
- `test/host/orchestrator.cjs` (in `npm run test:host -- --vsix …`) runs the CLI installed from the `.vsix` on the editor's own Electron, plans, runs and gets a green test, and opens the tab command.

Not covered: the real `cmd.exe` and `taskkill` outside the Windows CI, real Claude and Codex sessions, and real quota messages (see below).
