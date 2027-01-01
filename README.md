# Agent Lobby

Formerly Launcher for Claude Code & Codex.

[Leia em português](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/README.pt-BR.md)

Claude Code, Codex and local Ollama models in one chat, inside VS Code and Cursor: switch agents without starting over, resume conversations, team them up on a task (experimental), review changes file by file and manage skills, plugins, rules, agents, MCP servers, permissions and hooks.

Independent extension: it is not made or maintained by Anthropic or OpenAI. "Claude" and "Claude Code" are trademarks of Anthropic; "Codex" is a trademark of OpenAI.

![Claude Code and Codex in the same chat](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/chat.png)

## What it does

- **Open chat** from the editor title icon or the status bar. Under **Settings → General → Default chat**, choose `codex`, `claude` or `auto`. With `auto`, Agent Lobby uses Claude Code when available and Codex when only Codex is installed. In **Conversations**, resume project chats or start a new one with either extension.
- **See your subscription limits** of Claude and Codex, on the home screen and on the **Limits** button in the status bar: how much of each window is used and when it resets.
- **Chat in Agent Lobby's own sidebar.** The **Agent Lobby Chat** view, in the secondary sidebar next to Claude Code and Codex, brings the agents to the same message box: pick Claude Code, Codex or Local, the model, the effort and the permission mode, use commands with `/` and attach files and images. Each conversation has its own tab, where you can switch agents without starting over, and messages sent during a reply wait in a queue. It uses the program and sign-in of the official extensions.
- **Reviews AI changes.** Captured edits from Claude Code and Codex show up in **Changes**, grouped by your request and accompanied by a diff. For Claude Code, the panel also shows any explanation captured before the edit. Accept or reject a whole file, a single hunk or a whole request, in the panel or right in the editor, and undo a reject.
- **Local models in Chat.** Choose **Local** in the chat model picker. Run [Ollama](https://ollama.com/download) on `127.0.0.1:11434`, select **Add model**, and enter a model with tool support, such as `qwen2.5:1.5b`. Use **Refresh local models** to pick up models downloaded in the terminal. Agent Lobby uses the Codex executable from the official extension or the PATH. Start Ollama with `OLLAMA_CONTEXT_LENGTH=64000`: the [default 4K context](https://docs.ollama.com/context-length) on most graphics cards is too small for Codex's tools and prompt. Local has its own session and permission modes. You can switch a task to Codex in the same tab. Your next request sends the relevant conversation context to the cloud agent.
- **Captures what commands changed.** Formatters, `npm install`, code generators and MCP tools change files without going through Claude's edit tools. At the end of each Claude reply, Agent Lobby compares the project with how it was when you sent the request and lists those changes as **Changed by a command**, ready to review and reject. With Codex on the machine, the change log installs the same capture for Codex, so the files it changes show up the same way once you approve the hooks in Codex's `/hooks`.
- **Copies a summary for your PR.** One click puts a Markdown summary of the changes, grouped by request, on the clipboard.
- **Manages skills, plugins, rules, agents, MCP servers, permissions and hooks** in tabs of their own, including in multi-root workspaces. The Skills, Rules and MCP tabs also show Codex's skills, `AGENTS.md` files and MCP servers.
- Chat restores interrupted and queued requests paused. Each tab can have its own folder and title. Use @ to add context and Ctrl+F or Cmd+F to find messages.
- Next to the model picker, chat shows the background agents and tasks, which you can follow and stop one by one, and a ring with how much of the context is in use. Click the ring for the breakdown by category (Claude Code only) and the **Compact** button.
- Use **Attach files** to add files to a message. To share a conversation, open **Share context** and choose **Export context** or **Import context**. Review exported files for code and sensitive data before sending them.
- **Orchestrator (experimental).** Under **Model**, choose **Team · Claude → Codex → Claude** for Claude to plan and Codex to implement after confirmation. Once tests pass, the agent that did not write most steps reviews the diff. If quota or access runs out, the available agent can take over planning or implementation. Without a cross review of the tested commit, the automatic PR waits for you to check **View diff**. This choice applies only to this job, including on resume, and enables review even if the project has `review: false`. The **Orchestrator** tab takes a request and hands it to the `orquestra` CLI, which comes with the extension. The CLI plans it, shows you the plan, runs each step on Claude Code or Codex with your own subscription login, commits one step at a time on an `orquestra/…` branch, runs the project's test and, if you ask, opens the PR. Nothing is edited before you confirm the plan: when the request is vague, the planner asks first, and you can ask for changes to the plan or remove steps. When the job finishes or stops, a notification tells you and the card says what to do. The extension itself never runs `git` or `gh`. [How it works](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/orchestrator/README.md).

Each official extension handles its own chat, sign-in, models and permissions.

| Conversations | Claude + Codex team | Change review |
| --- | --- | --- |
| ![Conversations](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/conversations.png) | ![Claude + Codex team](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/orchestrator.png) | ![Change review](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/changes-sidebar.png) |

| MCP servers | Permissions |
| --- | --- |
| ![MCP servers](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/mcp.png) | ![Permissions](https://raw.githubusercontent.com/KauanCarolino/Extension-Claude-Code-Launcher/main/docs/images/permissions.png) |

## Getting started

The walkthrough (**Agent Lobby: Open the Walkthrough**) opens on install and takes you through these steps:

1. Install and open the official Claude Code or Codex extension.
2. Sign in to the account of the agent you are going to use.
3. Open the project folder.
4. Run **Turn On Change Log**. The hook runs with `node`, so Node.js must be on your `PATH`.
5. In Codex, approve the hooks in `/hooks`. Start a new conversation and request an edit.
6. Review the change in **Changes** or in the editor.

| Shortcut | Windows and Linux | macOS |
| --- | --- | --- |
| Next / previous hunk by Claude | `Alt+]` / `Alt+[` | `Ctrl+Alt+]` / `Ctrl+Alt+[` |
| Accept / reject the hunk at the cursor | `Alt+Shift+Y` / `Alt+Shift+N` | `Ctrl+Alt+Y` / `Ctrl+Alt+N` |

## Privacy and local data

- Review history stays on your disk. Agent Lobby Chat and the Orchestrator use Claude Code and Codex to send requests to Anthropic or OpenAI. With **Local**, model requests go to Ollama on your computer; the Codex program, its MCP servers and the commands it runs still follow your Codex configuration. **By default, when chat reaches a usage limit, the other provider receives the request, attachments and conversation context.** To prevent automatic transfers, turn off **Settings → General → Switch agents at the usage limit** before sending your request.
- For Claude Code, the change log adds hooks to the project's `.claude/settings.local.json` and keeps copies in `.claude/launcher-changes/`, which gets its own `.gitignore`. The hook only observes: it never approves or blocks a tool, and it never runs anything from your project. For Codex, it writes the turn hooks to `.codex/hooks.json`, which git does not ignore: do not commit it, because the script path belongs to your machine.
- To capture what commands changed, the hook notes the project state when you send a request and keeps copies of text files, within half of the storage budget and up to 2,000 files. `.git`, `node_modules`, `.claude` and what the project's `.gitignore` files list (in any folder, with `!` negations) are skipped. Turn it off with `claudeCodeLauncher.captureCommandChanges`.
- `.env` files, private keys, certificates and credential files are never copied (`claudeCodeLauncher.historyExcludedPatterns`). Reviewed history is cleaned up after 30 days.
- Changes made outside Claude (by you or other programs) are not captured while Claude is idle. During a response they are: the hook compares the project before and after and cannot tell who saved a file, so they show up as **Changed by a command**. Check those before rejecting.

## Remote windows, WSL and containers

Agent Lobby runs where your workspace is, like the official extension: in WSL, over SSH or in a dev container, the hook uses that machine's `node` and conversations live in that machine's `~/.claude`. Install Node.js 22+ there. **Reveal in file manager** reveals in the Explorer instead (or copies the path), and where the file system has no trash, rejecting a created file stops and asks you to delete it by hand: Agent Lobby never deletes permanently.

## Requirements

- VS Code 1.94 or later, or a compatible Cursor.
- The official Claude Code (`anthropic.claude-code`) or Codex (`openai.chatgpt`) extension to open its chat.
- Node.js 22 or later on the `PATH` of the machine where the workspace is, for the change log.
- A trusted workspace. Agent Lobby stays off in Restricted Mode.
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
| `claudeCodeLauncher.manageEditorGroups` | `false` | Lets Agent Lobby keep file tabs out of the chat's editor group |
| `claudeCodeLauncher.chat.autoTransfer` | `true` | At a usage limit, Agent Lobby Chat waits for subagents to finish, asks before stopping background commands and sends the request, attachments and recent context to the other provider (Anthropic or OpenAI). If both reach their limits, keep the tab open to resume at the earliest known reset. Use **Stop** to cancel. If no reset time is known, resume from the queue. |
| `claudeCodeLauncher.defaultChat` | `auto` | Chat for shortcuts and new tabs |
| `claudeCodeLauncher.showStatusBarItem` | `true` | Shows the default chat in the status bar |
| `claudeCodeLauncher.hookExecutionMode` | `auto` | How the hook is registered; `disabled` turns it off |
| `claudeCodeLauncher.orchestrator.cliPath` | empty | Another copy of the `orquestra` CLI for the Orchestrator tab. Empty uses the one that comes with the extension. Machine setting: a project cannot change it |
| `claudeCodeLauncher.orchestrator.autoResume` | `true` | Resumes a job of the Orchestrator tab that paused for quota at the time the limit message gave, while VS Code is open |

## Learn more

- [Full reference](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/docs/REFERENCE.md): review semantics, command capture, capture diagnostics, local data, remote windows, recovery and development.
- [What the tests prove](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/docs/VERIFICATION.md).
- [The orchestrator](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/orchestrator/README.md): commands, `.orquestra/project.json`, safety checks and tests.
- [Changelog](https://github.com/KauanCarolino/Extension-Claude-Code-Launcher/blob/main/CHANGELOG.md).

Licensed under MIT.
