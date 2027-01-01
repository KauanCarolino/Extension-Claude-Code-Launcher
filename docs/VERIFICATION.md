# Verification and compatibility

Verification details for Agent Lobby, kept out of the README so it stays short. The full behavior is in the [reference](REFERENCE.md). [Versão em português](VERIFICACAO.md).

## Verification scope

The tests in `test/chat.test.js` simulate the Claude Code and Codex protocols. They cover switching in both directions, queue order, attachments, Plan mode, waiting for subagents, quota resets and cancellation. After compiling, run `node --test test/chat.test.js` to repeat them. These tests use simulated accounts.

The test journeys cover activation, commands, preservation of preferences with group management off, CRLF, UTF-8 with BOM, rejecting a creation, undo, partial review and a human edit between captures. BOM, Unicode and line endings are checked in the document and in the saved bytes. A change in the presence of the BOM, mixed line endings and invalid UTF-8 must block the reversal.

In VSIX mode, an extra journey runs the installed hook on a synthetic file and checks its ingestion and review in the editor. The adapter tests cover write failures, recovery and concurrency. Notebooks with unsaved changes and virtual providers get real negative tests, which prove that buffers are preserved and mutations are blocked; this does not enable review of those resources, and reviewing resources that are not admitted blocks content changes.

These scenarios do not prove the authenticated opening of conversations or operation on remote hosts. The reports identify the editor, the system and the artifact of each run. A configured matrix is not the same as a passed result.

The regular validation pins VS Code 1.94.0, the minimum declared version. Every week, the compatibility workflow (`.github/workflows/compat.yml`) repeats the VSIX installation, the hook journey and the `official` contract on the latest stable VS Code and the current version of the official extension, to warn early when an internal Claude Code command (`claude-vscode.*`) or the hook format changes. A passing run holds for the versions of that date; the job summary records which ones.

The Node tests also load the view pages in Portuguese and with the English dictionary, and `test/l10n.test.js` fails when a phrase marked in the code has no translation or when the manifest uses a key missing from `package.nls.json` or `package.nls.pt-br.json`.

The **Local** agent is covered with a simulated Ollama and a simulated Codex; the tests that start the simulated Codex are skipped on Windows. On 2026-12-30, on Windows, the `codex.exe` from the official extension 26.1218.102019 was also run against a fake Ollama server: it accepted `modelProvider: ollama`, sent its requests to `CODEX_OSS_BASE_URL` and saved the client name as the session's `originator`, which is how Local conversations are told apart. No run with a real Ollama model has been done, so reply quality, tool use and context size are not verified.

## Remote environments

Agent Lobby and the official extension are workspace extensions: in a remote window, both run on the workspace host, and the hook uses that host's `node` and `~/.claude`. This follows from the manifest (`extensionKind: ["workspace"]` in Agent Lobby; the official extension does not declare `extensionKind` and, since it runs code, stays on the workspace) and has not been exercised in a real remote window: WSL, Remote-SSH, Dev Containers and Codespaces **have no automated test**.

What was verified on 2026-11-22, in 1.2.9:

- the entire Node test suite (407 tests, including the per-edit hook, the turn capture run as a process and the controller with a simulated editor) passed in a `node:22-bookworm-slim` container (Debian 12, Node 22.23.5), with an unprivileged user, a temporary `HOME` and no trash on the system;
- the tests cover, with a simulated editor, the two differences of a remote window: revealing in the Explorer or copying the path instead of opening the local file manager, and rejecting a created file stopping with the reason when there is no trash, without deleting permanently.

To check in a real remote environment, follow the list in [REFERENCE.md](REFERENCE.md#remote-windows-wsl-and-containers).

## Command capture

`test/hook-turn.test.js` exercises the turn hook with real files: creation, change and deletion by a command with reviewable before and after, a second `Stop` in the same turn, Edit/Write edits that are not repeated, a formatter after them and commands between two edits of the same file, the exclusions (`.git`, `node_modules`, root and subfolder `.gitignore` files with negations, privacy, binaries), the `.gitignore` rules (anchors, folder-only, negation, classes, `**` and escapes), paused capture, maintenance, a tampered manifest, the copy budget, collection of old copies and the process's empty output. `test/turn-capture.test.js` connects the result to the panel: the label, the request and the explanation taken from the transcript, and the terminal notice dismissed. The `official` contract with the real Claude Code still covers only the hook format on the Setup event; a real conversation with `UserPromptSubmit` and `Stop` is not automated.

## Hook compatibility

Hook compatibility is verified separately. Automatic mode requires the schema of the selected official extension to declare `command` with separate `args`. No minimum Claude version is assumed from that capability. See the [official hook contract](https://code.claude.com/docs/en/hooks#command-hook-fields).

## Orchestrator

The `orquestra` CLI has its own suite (`npm run test:orchestrator`, 218 tests), listed file by file in the [orchestrator README](../orchestrator/README.md#tests). It runs the whole flow (plan, steps, commits, test, repairs, push and PR to a bare repository in a temporary folder) with fake `claude`, `codex` and `gh` binaries, and covers the paths that stop a job: quota on one or both models, a denied file, files outside the step, a commit made by the worker, a planner that edits, a test that hangs, a stale lock and a dirty tree. It also covers the plan conversation (questions, replan, skip), twice the turns after a turn limit, a model per path, the base test, a checkout moved in the middle of a step, the copy of what is discarded, the repository lock, a deleted branch, the PR base, a repair kept inside the plan, quota only for failed calls, files left by the test or the check, context files, the handover of uncommitted edits on quota, the quota reset time, the cross review and the worktree per job. `npm test` adds the tab's side and a contract run: the packaged `dist/orchestrator/cli.js` goes through a whole job, including a quota pause recognized from the texts embedded in the bundle, and the tab's code reads every state it writes. The package test checks that the VSIX carries the CLI and that it runs without `node_modules`. In `--vsix` mode, the host test runs the installed CLI on the editor's own Electron through a whole job.

What this does not prove:

- **Real models.** No test calls Claude or Codex. The adapters are tested against fakes that follow the flags and output of Claude Code 2.x and of `codex exec --json`; the startup check (version and a probe with a fake flag) is what refuses a CLI whose flags changed.
- **Real quota messages.** The quota texts come from the Claude Code 2.1.331 binary and from the Codex source code, not from a captured run (`orchestrator/fixtures/quota/README.md`).
- **Windows.** Locally, Windows is simulated: `process.platform` is set to `win32`, and `cmd.exe` and `taskkill` are replaced by scripts that record their arguments. That checks the exact command line, not how the real `cmd.exe` reads it. The real ones run only in the Windows CI.
- **The interactive question** (`[y/N]`) is tested in a real terminal only on Linux, through `script`.
- **The stream of a real CLI.** The progress lines and the turn limit come from the `stream-json` events of the fake `claude` and the JSONL of the fake `codex`, shaped after the real ones. A real CLI that renames an event would lose the progress lines, not the result.
- **The tab's controller** ([`src/orchestra-view.ts`](../src/orchestra-view.ts)) has no automated test beyond opening the tab command in the host test; its rules (CLI lookup, arguments, job reading, buttons per state, message validation) are tested in `test/orchestra.test.js`. The page (`media/orchestra.js`) runs on a minimal DOM in `test/orchestra-page.test.js`, which checks when a request or an answer leaves its box; layout and focus in a real browser are not tested.

Local run on 2026-11-28, Linux x64, runner Node 23.6.0, with a VSIX built from the working tree before the release:

| Scenario | Editor | Result |
| --- | --- | --- |
| `test:orchestrator` (94 tests), `npm test` (419 tests), `test:package` | — | passed |
| `test:host --vsix --download-version 1.94.0` (16 checks, 2 of them for the orchestrator) | VS Code 1.94.0, host Node 20.16.0 | passed, with `TMPDIR` in the home because `/tmp` had no trash |

Local run of the 1.4.0 VSIX (SHA-256 `2e0486c127736eaa6384825a18ad48e107c5244c623524c6cc11db2a6b97c556`) on 2026-12-02 and 2026-12-03, Linux x64, runner Node 23.6.0:

| Scenario | Editor | Result |
| --- | --- | --- |
| `test:orchestrator` (172 tests), `npm test` (428 tests), `test:package`, `verify:package` | — | passed |
| `test:host --vsix --download-version 1.94.0` (16 checks, 2 of them for the orchestrator) | VS Code 1.94.0, host Node 20.16.0 | passed, with `TMPDIR` in the home and the real display (no `xvfb-run`) |

## 1.0.0 record

Local runs with the 1.0.0 VSIX (SHA-256 `2801856e2ab1cec8565d8ebe7beb7d788a1b2dba2cbf7b70961be4cd8ae4bbc8`), on 2026-11-20, Linux x64, runner Node 23.6.0:

| Scenario | Editor | Result |
| --- | --- | --- |
| `test:host` (14 journeys, including installed hook → external Node → rejection) | VS Code 1.147.0, host Node 24.22.1 | passed |
| `test:host` (14 journeys) | Cursor 3.30.14, API 1.128.0, host Node 24.22.1 | passed |
| `test:host:contracts multi-window` | VS Code 1.147.0 | passed |
| `test:host:contracts lifecycle` | VS Code 1.147.0 | passed |
| `test:host:contracts official`, official Claude Code extension 2.1.329 (linux-x64) | VS Code 1.147.0 | passed |

The SHA-256 refers to the package tested on that date, still named `claude-code-launcher`. After it, the extension was renamed `launcher-for-claude-code` (the previous name belongs to another publisher on the Marketplace), and the changelog and manifest changed. The packaged runtime code is the same, but the distributed package has a different hash; the evidence that holds for distribution is the CI run on the published commit. The limits in [Verification scope](#verification-scope) still apply: none of these scenarios proves an authenticated conversation.
