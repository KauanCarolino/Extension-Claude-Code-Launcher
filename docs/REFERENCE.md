# Agent Lobby reference

Full description of the behavior, the local data and the validation. For a quick overview, see the [README](../README.md). [Versão em português](REFERENCIA.md).

## Contents

1. [Requirements and compatibility](#requirements-and-compatibility)
2. [Installation](#installation)
3. [Getting started and language](#getting-started-and-language)
4. [Conversations](#conversations)
5. [Skills management](#skills-management)
6. [Plugins](#plugins)
7. [Rules, agents and MCP](#rules-agents-and-mcp)
8. [Permissions and hooks](#permissions-and-hooks)
9. [Agent Lobby settings](#agent-lobby-settings)
10. [Change review](#change-review)
11. [Command capture](#command-capture)
12. [Hooks and local data](#hooks-and-local-data)
13. [Remote windows, WSL and containers](#remote-windows-wsl-and-containers)
14. [Orchestrator (experimental)](#orchestrator-experimental)
15. [Operational commands](#operational-commands)
16. [Development and validation](#development-and-validation)

## Requirements and compatibility

- Visual Studio Code **1.94.0 or later**. In Cursor, the editor API must be compatible; the verified targets are in the table below.
- The official Claude Code (`anthropic.claude-code`) or Codex (`openai.chatgpt`) extension to open its chat.
- Optional, for the **Local** agent: [Ollama](https://ollama.com/download) running on `127.0.0.1:11434` and the Codex executable, from the official extension or the `PATH`.
- A trusted workspace and local files, needed for review and capture. Agent Lobby stays disabled in Restricted Mode.
- Node.js **22 or later** on the `PATH` of the machine where the workspace is (in a remote window, the remote one), both for development and for running the hook. The Node embedded in the Extension Host is independent from the terminal's Node. When the change log is configured and the `node` command is not found on the window's `PATH`, the **Changes** panel shows a warning, which goes away as soon as a capture event is observed.
- In virtual workspaces, review and the change log are unavailable, because they require folders on the local disk. Opening the chat depends on the official extension's support for that kind of workspace, which has not been verified.

| Editor | Host test targets |
| --- | --- |
| VS Code 1.94.0, host Node 20.16.0 | local macOS arm64; Linux, Windows and macOS in CI |
| VS Code 1.146.0, host Node 24.22.1 | macOS arm64 |
| Cursor 3.19.13, VS Code API 1.128.0, host Node 24.18.1 | macOS arm64 |
| VS Code 1.147.0, host Node 24.22.1 | Linux x64 (1.0.0: host, `multi-window`, `lifecycle` and `official` with Claude Code 2.1.329) |
| Cursor 3.30.14, VS Code API 1.128.0, host Node 24.22.1 | Linux x64 (1.0.0: host) |

The scope of the tests, what they do not prove and the hook verification are in [VERIFICATION.md](VERIFICATION.md). Every Monday, the **Compatibility with latest editor and Claude Code** workflow (`.github/workflows/compat.yml`) repeats the VSIX installation and the contract with the official extension on the latest stable VS Code and the current version of Claude Code; it can also be triggered by hand.

## Installation

1. In **Extensions**, open the `…` menu and select **Install from VSIX**.
2. Select the `launcher-for-claude-code-<version>.vsix` file.
3. Open the project folder and run a command from the **Agent Lobby** category.
4. To record changes, turn on the change log and start a new conversation. In Codex, approve the hooks in `/hooks`.

Updating the package does not publish the extension or send the history to an external service. The local data may contain code and parts of conversations; the storage policy is described in [Hooks and local data](#hooks-and-local-data).

## Getting started and language

The **Get started with Agent Lobby** walkthrough (command **Open the Walkthrough**, or the `…` menu of the Agent Lobby view) goes through five steps: install Claude Code or Codex, open the project folder, turn on the change log, start a new conversation and review. Each step is checked off when the action happens. The editor opens the walkthrough by itself on the first installation, unless `workbench.welcomePage.walkthroughs.openOnInstall` is off.

When the change log is on but no hook event has been observed, the **Changes** panel replaces the empty state with **Change log on: start a new conversation**, with a **New conversation** button: conversations opened before turning it on do not load the hook.

The interface follows the editor's language: Portuguese when the editor is in Portuguese, English otherwise. The `claudeCodeLauncher.language` setting (`auto`, `en` or `pt-br`) pins a language; the change fully applies after reloading the window. Command and setting titles and the walkthrough come from the manifest and always follow the editor's language.

## Agent Lobby Chat

The **Agent Lobby Chat** view sits in the secondary sidebar, next to Claude Code and Codex. Where the editor does not accept extensions in that sidebar (older VS Code and Cursor), it gets its own icon in the activity bar. It keeps conversations in tabs, where Claude Code, Codex and Local (Codex running an Ollama model) can take turns, with each tab tied to a local workspace folder. Behind it runs the program that ships with the official extension (or the `claude`/`codex` on the `PATH`), with the sign-in already done there: `claude -p` in `stream-json` and `codex app-server`.

- **Sign-in:** when `claude auth status` or `codex login status` answers that there is no sign-in, the view and the Conversations tab show **Sign in**, which runs `claude auth login` or `codex login` in a terminal. The button does not block sending; if the CLI fails or does not answer, it is not shown. After signing in, the tab's agent is reopened.
- **Tabs:** the new conversation button opens another tab, and dragging a tab changes the order. Each tab has its own agent, model, mode, draft and queue, and keeps working while another one is in view: its icon spins while the agent works and becomes a bell when it waits for your answer. Each open tab keeps one agent process running. When the window reloads, tabs with a conversation come back, each with its agent, model and mode; the process and the earlier messages are only loaded when the tab is viewed. A tab where more than one agent talked comes back with the last one that replied and shows only its part. Closing a tab that is working or has queued messages asks for confirmation.
- **History:** the clock button lists the folder's Claude Code, Codex and Local conversations and opens the one you pick in another tab, with its earlier messages. For Claude, the last 4 MiB of the conversation are read, including parts abandoned by a rewind.
- **Ollama models:** **Local** is always visible in the chat model picker. Start Ollama on `127.0.0.1:11434` and use **Add model** to download by name, including Hugging Face models (`hf.co/...`). The picker refreshes after the download and **Refresh local models** picks up changes made in the terminal. Its catalog filters out Ollama Cloud entries and embedding models, which cannot chat. Use a model with tool support and enough memory for its context window. Start Ollama with `OLLAMA_CONTEXT_LENGTH=64000`: its default on graphics cards with less than 24 GB is [4,000 tokens](https://docs.ollama.com/context-length), less than Codex's own instructions. Local always assumes a 64,000-token window, both for context usage and for automatic compaction, whatever value is set in Ollama. Local uses Codex's Manual, Accept edits and Plan modes, and the same approved change-capture hooks. It uses process-level settings and saves its own session in Chat history. Only conversations started by the Local agent are listed as Local, and they do not appear on the home screen. A Codex that uses Ollama through its own `config.toml` stays listed as Codex. To continue with Codex or Claude Code, switch manually in the same tab and send your next request. The cloud agent receives the context it missed. Local has no sign-in, subscription limits or automatic quota transfers.
- **Starting over:** in Claude Code, `/clear` empties the tab and starts another conversation; the previous one stays in the history. The queue, the model and the mode are kept. If a tab's conversation is no longer on the computer (Claude Code deletes old ones after 30 days by default), the tab says so and continues as a new conversation.
- **Settings:** the gear opens Agent Lobby's Settings tab.
- **Folder and title.** The first conversation starts in the first local folder. In a multi-root workspace, click the folder name in the message box to open another tab in the project you choose. History and links follow that folder. Double-click a tab or press F2 while it has focus to rename it.
- **Context and search.** Type `@` at the start or after a space to choose a file from up to 5,000 results in the folder. With text selected in the editor, `@selection` inserts it into the box. If the folder has diagnostics, `@problems` inserts up to 50 errors and warnings. Check the text before sending. Use Ctrl+F or Cmd+F in chat to search loaded messages in the tab. Search is also in the `/` menu.
- **Recovery.** Local workspace state stores pending and in-progress requests as text and attachment names. They return paused after reload. Check the history before releasing an interrupted request because the agent may already have done some work. Use the pencil to move a queued request to the empty box and reattach files. The pencil on an earlier message copies its text for a new request and preserves history.
- **Going back:** hover over a message sent to Claude and the **Go back to before this message** arrow returns its text to the box and removes what came after it from the conversation. The box must be empty and the reply finished; attachments must be added again. Claude continues in a copy of the conversation, created with your next message, and the original stays in the history. **Conversation only** does not touch files. **Conversation and files** also undoes the pending changes recorded from that point on, including those from subagents and, with command capture on, from commands; earlier edits to the same file stay in the review, and **Undo** in the notification restores the files. Files you already accepted, files that changed later (by you or another conversation), partly reviewed files and files without a copy of the earlier content are left as they are; the confirmation lists each case. Other effects of commands, such as packages, commits and databases, are not undone, and anything running in the background in the tab is stopped. You cannot go back to a message from before a `/compact`, or when Codex or Local is in the tab or joined after it.
- **Queue:** a message sent while the agent works waits its turn, above the box. Each one can be moved up, paused or cancelled; a paused one stays where it is and the others go past it. **Stop** and errors without automatic recovery pause the whole queue, until you release each message. The open file is the one from when you sent the message; the model and mode are the ones in place when it leaves the queue.
- **Agent, model and effort** share one menu. The list of models and levels comes from the agent itself. The effort stays fixed at the bottom of the menu while the models scroll.
- **Reply label:** each reply shows the agent, model and effort used for that message, such as `Codex - GPT (Medium)`. Replies resumed from the history show only the agent.
- **Chat colors:** your messages sit in subtle bubbles and tools appear in compact rows. Replies retain the color of the agent that wrote them, even after switching agents; tool types have their own accents. Icons and labels identify tool status. The appearance follows the editor's light, dark and high contrast themes, and respects reduced motion preferences.
- **Mentioned files:** a link to a file in a reply, or a snippet like `src/a.ts:10`, opens the file in the editor at that line. Only files inside the project folder open.
- **Formatting:** replies are shown as Markdown: headings, lists (nested and task lists), tables, quotes, code blocks, bold, italics, strikethrough, dividers and links. HTML written by the agent appears as text.
- **Copying:** on hover, each reply and each code block show a copy button. Replies are copied as Markdown.
- **Switching agents manually:** Claude Code, Codex and Local continue the same conversation, in the same tab. The one coming in gets, along with your next message, what it missed: the messages, the replies, the plans and a summary of the tools used, without their output, up to 60,000 characters. Longer transfers keep the first 12,000 characters and the end with a marker for the omitted part. This counts toward the usage of the agent that receives it. Each one keeps its own model, effort and mode in the tab. The switch waits for the current reply to finish and ends the process of the agent going out, along with anything it left running in the background and what you released with **Allow in this conversation**; when it comes back, it resumes its own session. A Claude `/` command goes alone, and the context waits for the next message. In the history, each agent keeps only its own part: they are separate conversations.
- **Automatic switching at usage limits.** Under **Settings → General**, **Switch agents at the usage limit** (`claudeCodeLauncher.chat.autoTransfer`) is on by default. When Claude Code or Codex reaches its limit, the chat waits for the tab's subagents to finish and announces the switch. If only commands remain, such as a development server, it asks once whether to stop them; without an answer, it waits for them to finish or for the quota to return. If the agent's own quota returns first, it continues the request without stopping anything. This also covers a limit reached when the agent resumes work on its own at the end of a background task. Without the other agent installed and signed in, there is no switch. The other provider receives the original request, attachments and the context described above. The incoming agent is asked to check completed work before continuing. Plan mode stays in effect. All other modes resume with manual permissions.
- **If the task is waiting.** If both agents reach their limits, keep the tab and window open to resume one minute after the earliest reported reset. **Stop** cancels the wait and pauses the queue. If a background task wakes the agent during the wait, **Stop** also interrupts that response. If it ends without reaching the limit again, the request returns to the queue, paused. If neither agent reports a reset time or the other agent is unavailable, check completed work and resume the queued request when access returns. Reattach files after reloading the window. Local commands such as `/compact` do not transfer automatically.
- **Background agents and tasks:** when Claude Code or Codex calls a subagent or leaves a command running, a button next to the model picker shows how many are in progress, across all tabs. It opens the list, with the time, tokens and current activity of each one; a subagent called by another appears below it. Click one for details: type, model, prompt, the last 100 tool calls (with failures marked) and the result. **Stop agent** or **Stop task** ends only that item. **Open transcript** shows what the subagent said and did in a read-only editor; for a command, **Open output** shows its output. The list keeps the last 30 finished items of each tab until `/clear` or closing the tab. It comes back when the window reloads, with up to 100,000 characters of each item's transcript, and anything that was running appears as stopped; for this, the extension keeps a copy in the workspace data and deletes it with the tab. Current Codex versions send the subagent its prompt encrypted: your message that led to the subagent appears instead. If the Codex version cannot stop a single command, the chat offers to restart the tab's agent, which keeps the conversation and stops everything in the background. The output of a Claude command appears as Claude writes it. Switching agents manually or closing the tab stops what is running, after a confirmation. A subagent's permission request shows its name and stays open after the main response ends.
- **Context usage:** the ring next to **Agents and tasks** shows how much of the model's window is taken and changes color from 80% on. It updates when the conversation opens, at the end of each reply and when you open the panel. For Claude Code, the panel breaks usage down by category and lists memory files, agents, loaded MCP tools and skills; anything loaded on demand is not counted. Codex and Local only report the total, after the first reply. **Compact** sends `/compact`, which asks the agent to summarize the conversation to free up space: this counts toward its usage, and the button waits for the current reply to finish.
- **Plugin bar:** what a Claude Code plugin draws above the box in the official extension shows up here too, with the plugin's name. Buttons wait for the current reply to finish and use the model and mode chosen in the chat. Text and buttons are drawn; plugin charts, fields and panes are not. An older Claude Code without support for native bars still works.
- **Shared Ponytail:** when Ponytail skills are available, Claude and Codex use the same bar in the tab. The level, **Details** and counters belong to the conversation, survive reloads and continue across agent switches; other tabs have their own state and `/clear` resets it. The bar adds up tokens and time reported by both agents; the displayed cost is only what Claude reports, since Codex does not provide cost. The initial level comes from Claude's native bar or Codex hooks; until then it shows `level`. A choice in the tab takes precedence over new processes' defaults and old levels in history. Normal messages carry the current level to both models without changing the plugin's global files. **Review** and **Audit** receive the other agent's context immediately; Claude is asked to invoke the skill through the Skill tool to allow this transfer. **Board** opens Ponytail's native board when available; its external records are still produced by the Claude plugin.
- **Commands:** the terminal button, or `/` in the empty box, lists the agent's commands and skills. In Codex, skills are inserted as `$name`.
- **Sharing context:** under **Share context** → **Export context**, the tab's conversation goes to a `.launcher-chat.json` file with messages, replies, plans, tools and only the names of attachments. Before saving, choose **Export everything** or **Without tool outputs**. Messages, commands and code snippets are kept in both options: review the file before sending it. The other person uses **Share context** → **Import context**, and the conversation appears in the empty tab or in a new one. Nothing is sent right away: the agent receives it with the next message, with the same 60,000-character limit as switching agents and the path of the full copy to consult. Sessions and permissions are not shared, and neither is the code: the person needs the same version of the project. The file can be up to 20 MB. The extension keeps a copy in the workspace data to reopen the tab, and deletes it when you close the tab or use `/clear`. After reloading the window, a conversation both agents took part in exports only the part of the tab's agent, with a notice.
- **Files:** the **Attach files** button opens the file picker, with no extension filter, and takes up to 20 per message. PNG, JPEG, GIF and WebP images are sent as images (up to 5 MB in Claude); the others, by path. A file open in the editor within the tab's folder is also mentioned by path; the `×` on its chip removes it. With lines selected, the label shows them and their numbers are sent too. Pasting code you just selected (several lines or a whole line) replaces it with `path#L1-L9`, which becomes a link in the label and in the sent message; copying a line without selecting it pastes plain text.
- **Pasting:** `Ctrl+V` (`Cmd+V`) in the box accepts text, images and files copied in the system's file manager, up to 20 MB each. The editor does not reveal where a pasted file came from, so the agent gets a temporary copy, deleted when you close the tab or the window; to have it edit the original, use **Attach files**. Text beyond 400,000 characters becomes an attached file.
- **Questions:** when Claude Code, Codex or an MCP server asks something, the view shows a form with the options or fields it wants. For Claude Code's questions you can also write another answer. What you have filled in stays when you switch tabs or panels, except passwords, which do not show in the conversation either. An MCP server can also ask to open a link: it is shown in full and only opens in the browser if you accept. A request the view cannot show is declined, with a note in the conversation.
- **Permission mode:** **Manual**, **Accept edits**, **Plan** and **Auto**. In Codex they become the approval policy and the sandbox: read-only in Plan, writing in the project folder without network in the others. No mode skips permissions. **Allow in this conversation** does not save a rule in the project settings. Codex's requests to use an MCP server's tool show up like the others.

Agent, model, effort and mode are remembered and apply from the next message on. Conversations keep going with the view closed, but reloading the window interrupts the reply in progress and pauses the queues. Conversations can also be reopened from the view's history or, in the official extension, from the **Conversations** tab. The change log works as in official conversations. The view has no dictation and no rewind.

## Conversations

Under **Settings → General → Default chat**, choose `codex`, `claude` or `auto`. With `auto`, Agent Lobby uses Claude Code when available and Codex when only Codex is installed. The editor title icon and the status bar open the selected sidebar. New tab commands use the same chat. This choice is independent of the Orchestrator model. Saved conversations reopen in their original extension.

The **Agent Lobby** container, in the activity bar, holds the view of the same name, with a navigation bar at the top: the **Conversations** button and the **More areas** menu (the button shows the open area; `Esc` or a click outside closes the menu), which opens **Skills** (see [Skills management](#skills-management)), **Plugins** (see [Plugins](#plugins)), **Rules**, **Agents**, **MCP** (see [Rules, agents and MCP](#rules-agents-and-mcp)), **Permissions** and **Hooks** (see [Permissions and hooks](#permissions-and-hooks)), **Orchestrator** and, last, **Settings** (see [Agent Lobby settings](#agent-lobby-settings)). The **Conversations** tab shows:

- **Limits**: a collapsible card with how much of each subscription window (5 hours and week) of Claude and Codex is used and when it resets. The **Limits** button in the status bar opens the Agent Lobby chat and shows the same in a menu that rises from the message box, like the model menu; its **Refresh** reads again and shows **Refreshing…** until it finishes. The values come from the official programs (`get_usage` in Claude Code, `account/rateLimits/read` in Codex), without a request to a model, and a reading is reused for 5 minutes. While the limits are on screen, the extension checks every minute; a failed reading is tried again after a minute. An account without subscription limits, such as one with an API key, and a failed reading say so instead of showing a number. The button follows `claudeCodeLauncher.showStatusBarItem`;
- **New conversation**: with both Claude Code and Codex installed, it asks which one to talk to; with only one installed, or with **Default chat** set to `claude` or `codex`, it opens right away. Claude Code opens in the official sidebar (in a tab where the editor would show that sidebar inside the Explorer, as in Cursor) and Codex (`openai.chatgpt`) in a tab (`chatgpt.newCodexPanel`);
- a list of conversations, one row per item, with the time on the right:
  - **Open**: conversations open in a tab, with a filled dot on the active tab and a hollow one on the others. Clicking moves the focus to the tab; the **×** button, shown on hover, closes it;
  - **Today**, **Yesterday**, **This week**, **This month** and **Older**: up to 15 recent conversations from the workspace's local folders, excluding those already open. Clicking resumes the conversation in a tab;
- on every row, a tag with the agent: **Claude** or **Codex**;
- **Search conversations**, available when the list has more than 6 conversations. The search ignores accents and case, and `Esc` clears the field.

The view title offers the **New conversation** and **Refresh conversations** actions. The view keeps the selected tab, and the **Show Conversations and Changes**, **Show Skills**, **Show Rules**, **Show Agents** and **Show MCP Servers** commands also switch between them. The list can be used with the keyboard: `Tab` moves the focus to it and the up and down arrows go through the rows.

Titles come from `~/.claude/projects/` or from `CLAUDE_CONFIG_DIR`, when set. The list also brings the Codex conversations started in the same folders: they come from `~/.codex/sessions/` (or `CODEX_HOME`), named by `session_index.jsonl` or, without a name there, by the first message. A click opens them in the Codex extension (`openai.chatgpt`) through the `/local/<id>` address. Orchestrator runs (`codex exec`) and subagents are left out, and only the start of the 256 most recently changed Codex files is read. Reading is asynchronous, uses a bounded cache and says when the list is partial. Results for a view that has already closed are discarded.

Agent Lobby says when the official extension is missing, when activation takes longer than expected, when the command is not available and when the opening of the tab is not confirmed. Authentication errors reported by Claude point the user to sign in. Agent Lobby has no public API to query the sign-in state, and an open tab does not prove that a new conversation started. When needed, the opening address uses the protocol of the editor in use, including `cursor://`.

### Editor group organization

Automatic group organization is **off** by default. The `claudeCodeLauncher.manageEditorGroups` setting keeps files out of the chat's group and manages the opening preferences. When it is turned off, only the values that still belong to the extension are restored. A later manual change ends management of that value until the setting is turned off and on again. A different workspace with the setting off does not restore the preferences managed by the current workspace.

## Skills management

The **Skills** tab lists Claude Code skills, with search and these filters:

| Filter | Source |
| --- | --- |
| **Project** | `.claude/skills/` of each local workspace folder |
| **Global** | `~/.claude/skills/`, or `$CLAUDE_CONFIG_DIR/skills/` when the variable is set |
| **claude.ai** | Synced skills; read-only |
| **Codex: project** | `.agents/skills/` of each local workspace folder |
| **Codex: global** | `~/.agents/skills/` and `~/.codex/skills/` (or `$CODEX_HOME/skills/`); folders starting with a dot, such as Codex's `.system`, are left out |

While any tab other than **Conversations** is active, the **Changes** view stays hidden, and it shows again when **Conversations** is selected.

For project and global skills, these operations are available:

- **Open** the `SKILL.md` or **reveal** the folder in the system;
- **Enable or disable**: the `SKILL.md` file is renamed to `SKILL.md.disabled`, and Claude stops loading the skill. This is an Agent Lobby convention, not a Claude Code feature: Claude Code simply no longer finds the `SKILL.md`. To re-enable without Agent Lobby, rename the file back;
- **Create**, giving a name (lowercase letters, numbers and hyphens) and a description; the created `SKILL.md` opens in the editor;
- **Delete**, after confirmation; the folder goes to the system trash.

The list refreshes when the disk changes. With no folder open, only global and claude.ai skills are shown. In a workspace with several folders, each project skill shows its source folder, and **+ New** asks which folder to create in.

## Plugins

The **Plugins** tab lists Claude Code's plugins in the same format, with the version and marketplace of each one:

| Filter | Source | What Agent Lobby changes |
| --- | --- | --- |
| **Local** | Installed only for you in the project (`.claude/settings.local.json`) | Enable, disable, install and uninstall |
| **Project** | Installed for the repository (`.claude/settings.json`) | Enable, disable, install and uninstall |
| **User** | Installed for all your projects | Enable, disable, install and uninstall |
| **Organization** and **claude.ai** | Set by the organization or synced from the account | Nothing |
| **Built-in** | Come with Claude Code | Enable and disable |

Agent Lobby neither reads nor writes the plugin registry. Every operation goes through the `claude plugin` command, run by the official extension's binary or, without it, by the `claude` on the PATH.

- **Open** the plugin's `README.md` (or `plugin.json`) from its name, or **reveal** the folder in the system. Built-in plugins have no folder;
- **Enable or disable** in the row's scope. When the project changes the state of a user plugin, the row says in which folder;
- **+ Install** shows what the marketplaces you already configured offer and is not installed yet. A plugin can run commands with your permissions: install only from sources you trust;
- **Uninstall**, after confirmation. The data saved by the plugin is kept (`--keep-data`). A plugin placed directly in `skills/` (`@skills-dir`) can only be enabled or disabled.

Changes apply to new conversations; in an open conversation, send `/reload-plugins`. To add marketplaces, or to configure or update plugins, use `/plugin` in the chat.

## Rules, agents and MCP

The **Rules**, **Agents** and **MCP** tabs follow the format of the **Skills** tab: search, source filters, groups with **+ New** and actions on each row. Clicking the name opens the file in the editor. The filters shown are **All** and the sources that have items or allow creation. Each list is read only while its tab is active and refreshes when the disk changes. With no folder open, only the global sources are shown.

In a workspace with several folders, the project sources (and the MCP **Local** scope) are read from each local folder, and each item shows its source folder. Creating in the project asks for the folder; approving or rejecting a server from `.mcp.json` writes to the `.claude/settings.local.json` of its folder. User and organization servers appear only once.

### Rules

The tab lists the instructions Claude Code loads in conversations:

| Filter | Source |
| --- | --- |
| **Project** | `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` of each local workspace folder, and `.claude/rules/**/*.md` |
| **Global** | `~/.claude/CLAUDE.md` and `~/.claude/rules/**/*.md`, or the same paths in `$CLAUDE_CONFIG_DIR` |
| **Organization** | Managed `CLAUDE.md` (`/etc/claude-code/`, `/Library/Application Support/ClaudeCode/` or `C:\Program Files\ClaudeCode\`); read-only, shown only when it exists |
| **Codex: project** | `AGENTS.override.md` and `AGENTS.md` at the root of each local workspace folder, which Codex reads |
| **Codex: global** | `AGENTS.override.md` and `AGENTS.md` in `~/.codex/` or `$CODEX_HOME` |

Each row shows the file's first heading or first line. A rule with `paths` in the frontmatter shows the globs under **Applies to**; without `paths`, the rule always applies. `CLAUDE.md` files in subfolders, which Claude Code loads on demand, are not listed.

- **Enable or disable**: `x.md` is renamed to `x.md.disabled` (including `CLAUDE.md`), the same Agent Lobby convention used for skills. To re-enable without Agent Lobby, rename the file back;
- **Create**: give a name (lowercase letters, numbers and hyphens) and, optionally, comma-separated globs, written to `paths`. The file is created in `.claude/rules/` or in the global folder and opened in the editor;
- **Delete**, after confirmation; the file goes to the system trash.

### Agents

The tab lists the subagents in `.claude/agents/` (**Project**) and in `~/.claude/agents/` or `$CLAUDE_CONFIG_DIR/agents/` (**Global**), including subfolders. The name shown is the frontmatter `name`, by which Claude Code identifies the agent, and the `model`, when set, appears next to it. A global agent with the same name as an active project agent is marked **overridden**, because the project one has priority.

Enabling and disabling (`.md` ↔ `.md.disabled`), creating (name and description) and deleting to the trash work as for rules. The created agent does not declare `tools`, so it inherits the conversation's tools.

### MCP

The tab lists MCP servers by scope, in Claude Code's priority order:

| Filter | Source | What Agent Lobby changes |
| --- | --- | --- |
| **Local** | `~/.claude.json`, in `projects["<folder>"].mcpServers` | Nothing |
| **Project** | the folder's `.mcp.json` | Approval, creation and removal |
| **User** | `~/.claude.json`, in `mcpServers` | Nothing |
| **Organization** | `managed-mcp.json` in the managed folder | Nothing |
| **Codex: project** | `[mcp_servers.<name>]` tables of the folder's `.codex/config.toml`, which Codex reads only in trusted folders | Nothing |
| **Codex: global** | `[mcp_servers.<name>]` tables of `~/.codex/config.toml` or `$CODEX_HOME/config.toml` | Nothing |

With `CLAUDE_CONFIG_DIR` set, the file read is `$CLAUDE_CONFIG_DIR/.claude.json`. Each row shows the transport (`stdio`, `http` or `sse`) and the command or URL. Arguments that look like secrets, credentials and URL query strings are hidden, and environment variables and headers are not shown. A server with the same name in a higher-priority scope makes the other one **overridden**, and entries that cannot work, such as a `url` without `"type": "http"`, appear **with an error** and the reason.

Codex servers are read-only and do not override Claude Code ones, because each program reads its own list. A server with `enabled = false` appears **disabled**; one with `url` is `http`. Clicking the name opens `config.toml` at the server's table; change them through the file or the `codex mcp` command. Servers written as inline tables (`mcp_servers.x = { ... }`) are not listed.

The state comes from Claude Code's configuration:

- servers disabled through `/mcp` in the project (`disabledMcpServers` in `~/.claude.json`) appear as **disabled** and are re-enabled through `/mcp` itself;
- `.mcp.json` servers appear as **pending** until approved, and as **disabled** when rejected in `disabledMcpjsonServers` of any `settings.json`.

Agent Lobby **never writes `~/.claude.json`**, which Claude Code rewrites all the time. Local and user servers can be opened at the matching entry of the file and must be changed through `/mcp` in the chat or the `claude mcp` command. For project servers:

- **Approve** or **reject in this project**: the name moves between `enabledMcpjsonServers` and `disabledMcpjsonServers` in `.claude/settings.local.json`, keeping the other keys. A rejection coming from another file (`.claude/settings.json` or the user's) cannot be undone by Agent Lobby, and the button does not appear in that case;
- **Create**: give a name (letters, numbers, hyphens and underscores) and a command, written as a `stdio` server, or an `http(s)://` URL, written as an `http` server. The server enters `.mcp.json` pending approval;
- **Remove from `.mcp.json`**, after confirmation. The file is usually shared through the repository.

Both writes reformat the JSON with 2-space indentation, refuse files with invalid JSON and only write if the file has not changed since it was read.

## Permissions and hooks

The **Permissions** and **Hooks** tabs read Claude Code's four settings files, from the most specific to the organization's:

| Filter | File |
| --- | --- |
| **Local** | `.claude/settings.local.json` of each local folder (only you) |
| **Project** | `.claude/settings.json` of each local folder (shared through the repository) |
| **User** | `settings.json` in Claude's configuration folder (`~/.claude` or `$CLAUDE_CONFIG_DIR`) |
| **Organization** | `managed-settings.json` in the managed folder; read-only |

**Permissions** shows one row per rule in `permissions.allow`, `ask` and `deny`, with the type (**allow**, **ask**, **deny**) and the `defaultMode` of each scope. A rule that also appears with a stronger type (deny beats ask, which beats allow) is marked **overridden**. **+ New** asks for the type and the rule in Claude Code's format (`Bash(npm test:*)`, `Read(./src/**)`, `WebFetch(domain:example.com)`) and writes it to the file of the chosen scope; **Remove rule** asks for confirmation. As with MCP, writes reformat the JSON with 2 spaces, refuse invalid JSON and only write if the file has not changed since it was read.

**Hooks** shows one row per handler, with event, matcher, type and the command without arguments that look like secrets. The change log's own handlers carry the **Agent Lobby** tag. The tab is read-only: the name opens the file at the event's entry. A file with `disableAllHooks: true` shows as a warning.

## Agent Lobby settings

The last tab, **Settings** (**Show Settings** command), gathers the `claudeCodeLauncher.*` settings in four groups: **General**, **Change review**, **Local history** and **Orchestrator**. The texts follow Agent Lobby's interface language, even when the editor uses another one.

Each change is saved right away to the user settings and applies to all projects. If the open project also sets the option, the tab says so and keeps showing the user value. Values outside the limits are refused. The list of files excluded from copies and the path of the `orquestra` CLI have an **Edit** button, which opens the option in the editor settings.

**Claude cache**, at the end of the tab, shows the space taken by:

- temporary session files: `claude` in the Windows temporary folder, `/tmp/claude-<uid>` on the other systems, or the `CLAUDE_CODE_TMPDIR` folder;
- Claude Code logs, in the `claude-cli-nodejs` folder of the user cache;
- `shell-snapshots`, `debug`, `image-cache`, `todos` and `statsig`, in Claude's configuration folder.

A pie chart shows the size of the disk that holds Claude's configuration folder and splits it into Claude cache, other files and free space, each with its percentage. A very small cache still gets a visible slice; the number next to it is the real one. If the temporary folder is on another disk, its size still counts as Claude cache here. When the system does not report the disk size, the chart does not appear.

**Clear what is unused** asks for confirmation and moves to the trash the items where nothing has changed for more than 7 days; a session folder only goes as a whole, and stays if its conversation was used in that period or is open. Each item is checked again before it goes, and anything that cannot be read is kept. Without a trash in the environment, nothing is deleted. Conversations, memory, plugins, sign-in and `file-history` (the restore points) are neither counted nor cleared.

## Change review

The **Changes** view gathers the edits captured from the Edit, Write, MultiEdit and NotebookEdit tools and, with [command capture](#command-capture), what commands and other tools changed. Capturing a notebook event does not mean the matching reversal is enabled.

### Scope per conversation

The panel shows only the files of the focused conversation and follows when you switch conversations. A notice at the top says which conversation is shown, and the **See all** action also includes changes from other conversations (the **Only this conversation** action restores the filter). When no conversation is identified, as with a new conversation still without messages, the panel shows all changes. **Accept all** and **Reject all**, in the panel, decide only the listed files; the matching palette commands decide every pending change.

The official chat tab only exposes the title, so the conversation is identified by comparing the tab label with every title each recorded conversation has had: the custom one, those generated by Claude and the first message. The official tab truncates long titles to 24 characters followed by "…", and that truncation is taken into account. Identification is redone when the tab changes and when the conversation's transcript is updated, because the generated title appears in the tab before it is recorded.

Since this identification can fail, the filter only hides changes that **another open chat tab** identified as its own:

- **Pending** changes from conversations without an open tab, such as the sidebar chat or a conversation not yet identified, stay visible. The notice says how many there are (**+ N pending from conversations without a tab**). The already reviewed history of those conversations stays out of the filtered view.
- With no chat tab open, the panel shows everything. With the focus on a file, the last focused conversation applies.
- Conversations with the **same title** are not told apart. The panel shows the changes of all of them together and the notice says how many conversations have that title.
- The filter only changes **what appears** in the panel. Accepting and rejecting still apply to the whole file, including hunks from other conversations in the same file.

### Sidebar panel

The **To review** block lists the pending files, with the `+`/`−` counts and the **new** or **deleted** mark. The **✓** and **✕** buttons at the end of each row accept or reject the file; clicking the row opens the review in the code. The panel shows partial decisions, the review phase and per-file blocks. A blocked file has its actions disabled, with the reason and guidance to resume the review.

The history is a compact list, without diffs, grouped by day and by the request that led to the edits. Each row shows the status, the file, the `+`/`−` counts and when the edit happened:

| Indicator | Meaning |
| --- | --- |
| Orange dot | Pending review |
| ✓ | Accepted |
| ↶ | Rejected |
| Orange ✓ | **Mixed** review |

Clicking a row shows the change in the code, and the diff icon, shown on hover, opens the before/after comparison of that edit. The tooltip shows the summary and the explanation recorded by Claude. The **Undo request** action shows when hovering over the request. The **See the diffs in a larger view** link, at the end of the list, opens the full panel.

The state shows next to the view title (**Change log configured**, **Change log off** or **Read-only**), and the number of files to review shows on the Claude Code icon in the activity bar. **Change log configured** means the handlers are present; observation and completion of captures are shown separately in the diagnostics.

The actions in the view title are:

- **Recover Locked Review**, when the window is read-only, and **Undo rejection**, when there is a rejection to undo;
- **Refresh** and **Larger view**;
- in the `...` menu: accept or reject all pending changes, turn the marks in the code on or off, turn the change log on or off, **Clear Reviewed History**, **Delete All Local Review Data** and **Release Review to Another Window**.

Each request in the history offers, on hover, **Accept request** and **Undo request**. Both only reach the files whose pending changes all came from that request; a file with changes from other requests is left for the per-file decision.

**Copy changes summary** (in the view's `...` menu, in the larger view's bar or from the palette) puts on the clipboard a Markdown summary of the visible changes, grouped by request: file, action, line counts, state and the first part of Claude's explanation. It is a starting point for a PR description.

### Larger view

The **larger view** opens the same panel in a tab, with the actions in the top bar. Each edit is a card with the summary, the request and the explanation found in the transcript, plus the diff hunks, with a **Unified / Side by side** toggle. Hunks with more than 60 lines start collapsed. Open cards, the collapsed block and the legend are kept when the panel reopens, and scrolling does not jump when a new change arrives. When the review is read-only, the buttons that change it stay disabled, and a notice explains why.

### Decision semantics

- **Accept** keeps the content and records the decision. Accepting a hunk adds only that hunk to the review base.
- **Reject** restores only the part still pending. A part accepted in the editor stays accepted when using the panel or reloading the window.
- A review with accepted and rejected parts gets the **mixed** state. Contiguous edits covered by the decision have all their identifiers represented.
- Human edits, external changes, ambiguous identity and insufficient snapshots set up barriers. The action may be blocked or reach only the proven contiguous segment; Agent Lobby does not go back through a human edit to complete the batch.
- Rejecting a created file restores its **absence**. An empty file and a missing file are different situations. Deletions use the trash, and a failure does not lead to an attempt at permanent deletion.
- A decision that changes content only completes after applying, saving and verifying the result. A save failure is not shown as a completed rejection. The result distinguishes the content change, the save and the persistence of the decision; cancellations, conflicts and pending recovery get specific per-file guidance.
- **Undo Last Reject** uses recovery persisted per item. Conflicting items stay recoverable and are not consumed as if they had been restored. An interrupted intention may require reconciliation before a new action. If it can no longer finish, accepting the whole file discards it and keeps the current content.
- When saving changes the restored text (`formatOnSave`, trimming spaces, final newline), the extension writes the requested text straight to disk.

### Review in the editor

Code lenses offer **Accept** and **Reject** per hunk and, when there are several hunks, options to accept or reject all of them. The **Hide marks** command accepts the file's pending changes; to hide only the presentation, turn off `claudeCodeLauncher.inlineChanges`.

The lenses' **Side by side** mode compares the base of the current review, including partial decisions, with the observed file. A card's comparison shows the historical before/after of the matching edit. The two comparisons answer different questions.

Pending files get the letter **C** in the Explorer, and the status bar shows their count. `Alt+]` and `Alt+[` go through the hunks; on macOS, where those keys type characters, the shortcuts are `Ctrl+Alt+]` and `Ctrl+Alt+[`. `Alt+Shift+Y` and `Alt+Shift+N` (on macOS, `Ctrl+Alt+Y` and `Ctrl+Alt+N`) accept and reject the hunk under the cursor, with the same review check as the lens; outside a hunk, nothing is decided. Colors can be adjusted by the theme, including `claudeCodeLauncher.pendingChangeForeground`.

## Command capture

The Edit, Write, MultiEdit and NotebookEdit tools are captured on each call. A formatter, `npm install`, `sed -i`, a code generator or an MCP tool change files without going through them. With `claudeCodeLauncher.captureCommandChanges` on (the default) and the change log on, Agent Lobby installs two more handlers, without a matcher:

- **`UserPromptSubmit`** (you send a request): the hook walks the project, notes the size, date and hash of each file in `turns/<conversation>.json` and keeps a copy of each text file in `turn-blobs/`. Files that have not changed since the previous request reuse the hash and the copy;
- **`Stop`** (Claude finishes the reply): the hook walks again and records in the log, with the tool `Command`, each file created, changed or deleted that an edit captured in the same turn does not explain. The "before" is the copy from the start of the turn, or the "after" of the file's last captured edit; the "after" is the current file;
- **before each edit** (in the same `PreToolUse` that already captures it): if a command changed that file since the last state the turn knows, the hook first does the `Stop` walk for that file only, so the command's change enters the log in the order it happened. Without a command in between, nothing is walked.

These changes enter the review like the others, labeled **Changed by a command** (or **Created by a command**): accepting, rejecting, undoing and the barriers work the same way. The request and the explanation come from the transcript: the turn's last terminal call (or, if there is none, the last call of any tool) after the message that opened the turn. With turn capture configured in every folder, the terminal command notice no longer appears, because what the commands change is already in the list.

Limits and what is left out:

- `.git`, `.hg`, `.svn`, `node_modules`, `.claude`, what the project's `.gitignore` files ignore, the privacy exclusions and symbolic links never enter. Each folder walked reads its own `.gitignore` (up to 200 files per walk, 400 rules and 64 KiB each), with git's rules: the last matching rule decides, `!` re-includes, a `/` at the start or in the middle anchors the pattern to the file's folder, a trailing `/` applies only to folders, and `*`, `**`, `?`, `[...]` and `\` work. As in git, an ignored folder is not walked, so `!` re-includes nothing inside it. `.git/info/exclude` and the global `core.excludesFile` are not read;
- up to 5,000 files and 24 folder levels per walk, 4 seconds of walking and 200 changes per turn; beyond that, the turn is marked as limited and files that were not walked are not taken as deleted. A file that was not in the initial list counts as created only when that list was complete and the file was born after it; otherwise its "before" is unknown and it cannot be rejected, so a file that already existed never goes to the trash;
- the copies from the start of the turn use at most half of `historyMaxStorageMB` and 2,000 files of up to 512 KiB. A file without a copy shows as changed, but without the content from before, and cannot be rejected;
- binaries do not enter: only UTF-8 text is reviewed;
- two conversations working at the same time in the same project may attribute to one of them what a command from the other changed.

The hook runs nothing from the project (not even `git`): it only reads files. It writes nothing to its output, because a `UserPromptSubmit`'s output would be handed to Claude as context. Copies in `turn-blobs/` not referenced by any manifest are collected at the start of the next turn, after 10 minutes; manifests of conversations that never reached `Stop` go away after 7 days.

## Hooks and local data

Turning on the change log configures Agent Lobby's own handlers in `.claude/settings.local.json` (`PreToolUse` and `PostToolUse` for edits and, with command capture, `UserPromptSubmit` and `Stop`) and copies the script to `.claude/launcher-changes/`. The hook command uses a separate executable and arguments. Mixed groups keep third-party handlers; invalid JSON or a concurrent change block the configuration update.

With only the Codex extension installed and `hookExecutionMode` set to `auto`, the change log uses only `.codex/hooks.json` for hooks and keeps history in `.claude/launcher-changes/`.

With the Codex extension or its data folder (`~/.codex` or `CODEX_HOME`) and command capture on, turning on the log also writes `UserPromptSubmit` and `Stop` to `.codex/hooks.json`, with the same script, as the line `node "<script>" turn-start` (Codex only accepts a shell line; a path with quotes, `$`, a backtick or `%` blocks the write). Codex edits through `apply_patch`, with no file path in its input, so its changes come in through turn capture, as **Changed by a command**, without request or explanation. Codex only runs these hooks in trusted folders and after they are approved in its `/hooks`; the approval covers the exact command text, which does not change between updates. A Codex session may start in a subfolder: the script finds the root from where it was installed. Repair, when the extension starts, only keeps in step the Codex handlers that turning on the log installed: it never creates `.codex/hooks.json`. Turning the log off removes these handlers and keeps third-party ones; an invalid `.codex/hooks.json` is left as it is and only produces a warning, without undoing the Claude registration. Unlike `settings.local.json`, `.codex/hooks.json` is not ignored by git: do not commit it, because the script path belongs to this machine.

`auto` mode requires a capability proven in the schema. `exec` mode is an explicit choice, meant for a harness whose compatibility with that format has been verified. `disabled` mode turns off the managed hooks. There is no automatic fallback through a shell. The hook only observes the edit: a capture failure neither authorizes nor prevents Claude's original operation.

When the extension updates, the script of already configured hooks is repaired automatically, when the capability, the policy and write ownership allow it. A paused capture stays paused. Blocks are reported; to turn the change log back on, use **Turn On Change Log** and start a new conversation, so Claude loads the configuration.

The hook script lives in the project folder and runs on each Claude edit. On each panel refresh, the copy is compared with the one the extension ships. The window that owns the review restores a missing or different copy and, when the content differed, shows a warning; a read-only window only reports the difference. This check shortens the time a replaced script stays in effect, but does not prevent it from running before the check.

### Capture diagnostics

The **Changes** view shows the diagnostics per workspace folder, distinguishing four pieces of information:

| Information | What it proves |
| --- | --- |
| Configuration | Agent Lobby's handlers were found in the local configuration |
| Execution capability | The schema accepts a separate executable and arguments, `exec` was chosen explicitly, or the capability remains unknown |
| Observation | The hook recorded, with a date, an attempt and its stage |
| Known completion | There is evidence of an event recorded in the history; content availability is shown separately |

The hook configuration does not prove that Claude ran it, and an event before the edit does not prove its completion. The panel gives guidance for situations such as pause, quota, permission, space, preparation or unavailable writing. If an attempt fails after a completed capture, the earlier evidence stays dated and does not represent current successful activity.

Diagnostics use immutable records, with admitted stages and reasons, without code, prompts, transcripts, absolute paths or raw exceptions. Reading is bounded. Legacy, incompatible or unreadable data, as well as incomplete reads, show as unknown or partial diagnostics, keeping the information found. Changes to the diagnostics can refresh the panel even without a new history entry.

**Coverage is not universal.** The hooks cover Edit, Write, MultiEdit and NotebookEdit. Bash, PowerShell, MCP and external changes are not covered by that matcher.

So that an empty list does not look like "Claude touched nothing", the panel reads the terminal commands (Bash and PowerShell) Claude asked for in the focused conversation, or in the conversations with pending changes when nothing is focused, straight from the transcript. Recognized read-only commands (`ls`, `cat`, `grep`, `git status`, `git diff` and the like, without redirection to a file) are ignored; the others count as a possible write, and the panel says how many there were, with the program names and a shortcut to source control. Nothing is captured and no new hook is installed: the notice does not show the command text and does not prove that anything changed. The transcript is read incrementally, up to 8 MiB from the end on the first read; beyond that, the count is marked as partial. Excluded, large or insufficient content is not presented as a full copy. Snapshot availability does not skip the conflict and admitted-resource checks that precede a reversal either.

### Content policy

The history holds local copies in plain text, without encryption of its own. The default exclusions avoid new copies of `.env`, private keys, certificates and certain credential files. Excluded names and patterns include `id_ecdsa`, `id_dsa`, `.npmrc`, `.netrc`, `*.crt`, `*.cer`, `*.jks` and `*.keystore`. The policy also prevents new copies of requests and explanations about excluded files, including in old events. Changing an exclusion does not delete earlier copies or guarantee that every possible secret is recognized. Files over **512 KiB** do not have their full content captured.

| Setting | Default | Effect |
| --- | --- | --- |
| `claudeCodeLauncher.inlineChanges` | `true` | Shows the review marks |
| `claudeCodeLauncher.manageEditorGroups` | `false` | Turns on group and preference management |
| `claudeCodeLauncher.defaultChat` | `auto` | Chat for shortcuts and new tabs |
| `claudeCodeLauncher.showStatusBarItem` | `true` | Shows the default chat in the status bar |
| `claudeCodeLauncher.showPermissionsTab` | `true` | Shows the Permissions tab in Agent Lobby |
| `claudeCodeLauncher.showHooksTab` | `true` | Shows the Hooks tab in Agent Lobby |
| `claudeCodeLauncher.hookExecutionMode` | `auto` | `auto`, `exec` or `disabled`. Machine setting: a project's `settings.json` does not change it |
| `claudeCodeLauncher.historyExcludedPatterns` | Sensitive file patterns | Exclusions for new copies; accepts `*`, `**` and `?`. Patterns from a project's `settings.json` add to the user's and do not replace them |
| `claudeCodeLauncher.historyRetentionDays` | `30` | Retention of the reviewed history; `0` turns off cleanup by age |
| `claudeCodeLauncher.historyMaxStorageMB` | `128` | Local budget, in MiB; when the limit is reached, new captures are paused |

When the stored texts pass half of the 64 MB limit and the reviewed ones take at least an eighth of it, the older half of the reviewed edits leaves the history, before the retention days are up. Pending items, partial decisions and references needed for recovery are not discarded to meet the budget. A partial read or an invalid record prevents claiming that the whole history was processed. The diagnostics of invalid entries avoid copying their content into reports again.

### Data cleanup

**Clear Reviewed History** removes the eligible history entries, keeping reviews and recovery. For that reason, it does not free all the storage.

The window that owns the review also collects, on opening and every six hours, the items that no flow uses: markers in `completed/` and preparations in `pending/` older than 24 hours, and copies in `review-blobs/v1/` not referenced by the canonical state, the previous generation or the backups, including those a crash left half written. **Clear Reviewed History** runs the same collection right away. Files with unknown names, captures in progress and recent copies are kept.

**Delete All Local Review Data** asks for confirmation, pauses the capture and requires cooperating producers to be stopped. The command removes Agent Lobby's own review and recovery data, keeping the project's current files and third-party configuration. The capture stays paused until the user turns it on again. Failures and conflicts are reported as a partial or blocked cleanup, with an inventory of what was left by category and guidance for the next attempt. An incomplete inventory is not presented as the absence of data. The command does not delete Claude's original transcripts, external backups or copies in Git.

An interrupted cleanup keeps a minimal intention in `purge-state.v1.json`, without file or conversation content. While this marker exists, version 0.10 and later block the review and the automatic repair, so the remaining data is not ingested again. Resolve the condition shown and repeat **Delete All Local Review Data**; do not remove the marker by hand, as it is only deleted after the disk and memory steps finish.

### Files and recovery

The `.claude/launcher-changes/` folder is local and gets a Git exclusion rule. Do not force it into Git, as it may contain code and private metadata.

| Path | Responsibility |
| --- | --- |
| `log.jsonl`, `blobs/` | Captured events and content versions |
| `review-state.v1.json`, `.prev`, `review-blobs/v1/` | Canonical state, previous generation, decisions and recovery |
| `status.json` | Projection of complete decisions, for compatibility; the mixed state is not turned into a uniform decision |
| `review-writer.lock` | Cooperative ownership of review writing; empty, it was left by a crash and can be recovered |
| `review-migration-backups/` | Migration and recovery backups; a recovery that succeeds keeps the three newest |
| `purge-state.v1.json` | Prepared or partial cleanup intention; blocks automatic recreation until an explicit new attempt completes |
| `meta.json` | Request and explanation linked to the events |
| `capture-policy.json`, `capture-status.json` | Capture policy, pause and legacy diagnostics; on their own, they do not prove completion |
| `capture-diagnostics/v2/observations/`, `capture-diagnostics/v2/completions/` | Separate evidence of attempts and completions; conservative retention of 32 valid records per category, keeping unknown data |
| `active/`, `pending/`, `completed/` | Hook coordination and idempotency; old markers are collected automatically |
| `turns/<conversation>.json`, `turns/index.json` | Project state at the start of each conversation's turn and the hash index of command capture |
| `turn-blobs/` | Copies of the text files from the start of the turn; those cited by the log are copied to `blobs/` |

#### Write ownership

Only one window writes the review of each project at a time; the others stay read-only. The owning window uses **Release Review to Another Window**, and the window taking over uses **Recover Locked Review**. An active or ambiguous owner is not removed because of the lock's age.

After a crash, the next window opens read-only and, when the process recorded as owner no longer exists, offers **Recover review** once. Ownership is never taken without that confirmation, because the folder may be open on another machine or container. The recovery command checks the owner.

If there is an orphaned `review-recovery.lock`, the procedure is offline:

1. Close every window and conversation that uses the project.
2. Make a copy of `.claude/launcher-changes/`.
3. Check the recorded PID.
4. Remove **only that guard**, after confirming the process has ended.

Do not remove the lock of an active window or edit the canonical state to force a decision. A capture maintenance guard also requires quiescence and inspection before any intervention.

#### Interrupted hooks

A hook interrupted while running (timeout, process or machine crash) leaves its record in `active/` and, sometimes, a `.post` marker in `pending/`. Maintenance removes these records when they have the format the hook creates, are older than 30 seconds and belong to a process that no longer exists; the `.post` marker is removed when no record is left in `active/`. Records from active or recent processes, or with unknown names, keep blocking maintenance.

#### Earlier versions and downgrade

From 1.0.0 on, the versioned formats in this folder are compatible within the 1.x series: a 1.x version reads what any earlier 1.x wrote. The full commitment is in the [CHANGELOG](../CHANGELOG.md).

Version 0.7.0 does not take part in this protocol. Do not keep old and new versions writing to the same project. To downgrade, stop the writers and keep the review folder, because the old format does not represent partial decisions, the mixed state or all of the current recovery. Reinstalling the earlier executable does not undo the content of the files.

Versions 0.8 and 0.9 also do not recognize the cleanup intention introduced in 0.10. An interrupted cleanup must be finished with version 0.10 or later before considering a downgrade. Using those versions at the same time during cleanup is not supported.

## Remote windows, WSL and containers

Agent Lobby declares `extensionKind: ["workspace"]`: in a remote window (WSL, SSH, dev container, Codespaces), it runs on the workspace host, like the official Claude Code extension, which is also a workspace extension. So:

- the hook runs with the remote host's `node`; Node.js 22+ must be installed there, on the `PATH` of the Claude Code process;
- the conversations, global skills and the user's `settings.json` are those in the remote host's `~/.claude`;
- the review data lives in `.claude/launcher-changes/` inside the remote workspace;
- the capture diagnostics report the environment (for example, "remote window (wsl)").

Two actions depend on the local machine and change in a remote window:

- **Reveal in file manager** reveals the file in the Explorer when it belongs to the workspace; outside it (for example, in `~/.claude`), it copies the path and says so;
- the **trash** does not exist in every environment (it is often missing in containers). Without it, rejecting a file created by Claude and deleting skills, rules or agents stop, and the notice says that the trash is not available or that another program is using the file: Agent Lobby never deletes permanently.

What was verified and what was not is in [VERIFICATION.md](VERIFICATION.md#remote-environments). To check in a remote environment: open the remote window, install the extension there, turn on the change log, start a new conversation, ask for an edit and a command (`npm run format`, for example) and check the **Changes** panel and the capture diagnostics.

## Orchestrator (experimental)

The **Orchestrator** tab of the Agent Lobby view (**Show Orchestrator**) sends a request to the `orquestra` CLI and shows its jobs. The CLI does all the work: it plans, routes each step to Claude Code or Codex, commits, runs the project test and opens the PR. The models only edit the files of the step they are handed. The extension never runs `git` or `gh`, and the request goes to the CLI through standard input, never on a command line or through a shell. The commands, the job file and every safety check are in the [orchestrator README](../orchestrator/README.md).

Under **Model**, choose **Team · Claude → Codex → Claude** for Claude to plan and Codex to implement after confirmation. Once tests pass, the agent that did not write most steps reviews the diff. If quota or access runs out, the available agent can take over planning or implementation. Without a cross review of the tested commit, the automatic PR waits for you to check **View diff**. This choice applies only to this job, including on resume, and enables review even if the project has `review: false`.

1. Pick the folder (in a multi-root workspace) and the **Model** of the job, type the request and press **Plan**. Outside Team mode, the selected model plans and runs the steps. If it hits its quota, the other one takes over. The planner reads the project with no write tool and replies with a plan: a goal and steps, each with the files it may edit, the references it only reads, when it is done, a confidence and a risk. The typed request leaves the box only once the job exists, and the draft stays there if you close the view.
2. When the request is not enough to plan, the planner replies with up to three questions. **Answer and plan** sends your answer, and it plans with it. **Plan without answering** lets it go on with its best assumptions, written in the plan.
3. The plan shows up as a card, with the path and the turn cap of each step and the total. Nothing is edited yet and no branch exists. Right after planning, the CLI runs the project test on the starting commit (**Base test**), so you learn before any edit whether it already fails or leaves files in the working tree. **Ask for changes** sends a comment ("drop step 6"), and the planner redoes the plan from the previous one. The trash icon of a step removes it from the plan. **Confirm and run** creates the `orquestra/<id>-<slug>` branch, runs each step and commits it, then runs the project test. With **Open a PR at the end** checked on the card, it also pushes the branch and opens the PR with `gh`. The card says where the PR goes: into the base branch when the job started from a commit already in it, otherwise into the branch the job started from, so the PR never carries commits that are not the job's. **Discard plan** deletes the job.
4. While a command runs, the tab shows the live log, with each tool the model uses and the turn it is on, and **Stop**. Stop ends the CLI, and the CLI ends the model and the test it started.
5. When the job finishes or stops, a notification tells you, even with the tab in the background. The card explains the stop in the interface language and offers the action that solves it:
   - **Try with more turns**, when a step ran out of turns (each new attempt gets twice as many, up to 40);
   - **Try with codex** (or claude) and **Skip step**;
   - **Resume** and **Resume, discarding leftovers**, which first drops the half-done edit of an interrupted step;
   - **Continue in chat**, which copies the job context (the request, the step, where it stopped and the end of the test output) and opens a conversation in the default chat;
   - **Archive**, which takes the job off the list without touching its branch.

A red test gets up to two repairs, the second one on the other model. When a model hits its quota, the step goes to the other one; with neither available, the job pauses (**paused: quota**) until you resume it. A job that came committed in the repository is never resumed: its plan and commands may be someone else's. A step that touches a denied file, edits files outside its list or commits by itself stops the job (**needs you**), and nothing of it is committed. The working tree is the one you edit in: before it discards an attempt, the CLI copies its files to `.orquestra/jobs/<id>.runs/discarded-…/` (except those on the deny list), so a file you saved during the step is not lost. If the checkout moves to another branch in the middle of a step, the job stops and discards nothing. Only one job at a time uses the working tree: two windows, or the terminal and the tab, never plan or run at once in the same repository (the lock is `.git/orquestra.lock`). A job whose branch was deleted after steps were committed on it stops instead of quietly redoing them. A repair changes only the files of the plan, and the `.orquestra/` folder is out of the models' reach, so none of them can swap the test command it is judged by. With Claude, the deny list is also a permission rule: it does not even read a denied file.

**Attach files**, next to the request, sends specs, examples or notes to the planner (up to 10 per job). A file of the repository goes by its path; a text file from outside goes in full into the planner prompt. External PNG, JPEG, GIF and WebP images go as visual input to Claude and Codex, up to 5 MB each and 20 MB in all. The job keeps a snapshot for resume and replan; the planner describes the visual requirements in the steps. When a model hits its quota in the middle of a step or a repair, the other one gets the uncommitted edits and finishes them. When the limit message says when the quota comes back, the card of the paused job shows the time, and with `claudeCodeLauncher.orchestrator.autoResume` on (the default) the tab resumes the job then, once, while VS Code is open, in any folder of the workspace.

The orchestrator settings have two switches, saved in `.orquestra/project.json`:

- **Cross review** (`review`): after a green test, the other model reviews the branch without editing it. Its problems become one repair and the test runs again. Problems left over show on the card, go into the PR, and hold an automatic PR until you open it with **Open PR**.
- **One worktree per job** (`worktree`): the job runs in its own git worktree under `~/.orquestra/worktrees/`, so your checkout stays on its branch and your uncommitted edits do not block the job. `setup` in the project file (such as `npm ci`) prepares the new worktree; a setup that fails stops the job (**needs you**). The card shows the folder, with a button that opens it in a new window, and the worktree goes away when the job passes, is discarded or is archived. It never goes away with files that would be lost (uncommitted, or ignored ones that neither `setup` nor the test created): a finished job keeps the worktree, discarding is refused and archiving saves them first. Jobs still run one at a time per repository.

The settings also pick a model per stage (planning, short steps, full steps, repairs and review) for each provider, saved in `models`. A stage left on **CLI default** uses the provider's own default; a review without a model uses the planning one. For Claude the choice is Haiku, Sonnet or Opus. For Codex the list is the one the Codex CLI shows for your account, read from its cache (`~/.codex/models_cache.json`, or `$CODEX_HOME`), and **Other model…** takes a name typed by hand; before Codex has ever run, the stage is a text box.

| File | What it is |
| --- | --- |
| `.orquestra/project.json` | The project's test command, base branch, deny list, remote, limits, plan language (`language`), the model of each path (`models`), the base test (`baselineTest`), the cross review (`review`), the worktree per job (`worktree`) and its `setup`. It is meant to be committed. **Create** in the tab writes a starting one, with `npm test` when `package.json` has a test script, and opens it. Without it, the CLI uses `npm test` on `main` |
| `.orquestra/jobs/<id>.json` | One job: request, plan, steps, test result, times. Local: the CLI adds `.orquestra/jobs/` to `.git/info/exclude`, so it never touches your `.gitignore`. The tab reads these files directly and redraws when they change |
| `.orquestra/jobs/<id>.runs/` | The output of each failed model call, without the conversation transcript, to diagnose it, and what each discarded attempt had changed (copied, or moved there when it is not copied) |
| `.orquestra/jobs/archive/` | Archived jobs, off the list and the tab |
| `~/.orquestra/calibration.json` | How often each confidence band passed the test on the first round, which decides between the short and the full path of a step (`$ORQUESTRA_HOME` moves it) |

The tab looks for the CLI in this order: the `claudeCodeLauncher.orchestrator.cliPath` setting (machine scope only, so a project cannot point it at another program; a path that does not exist is an error, not a fallback), the build next to the extension in development (`orchestrator/out/src/cli.js`), the copy that comes in the VSIX (`dist/orchestrator/cli.js`) and `orquestra` on `PATH`. It runs the CLI with `node` from `PATH` or, without one, with the editor's own Electron as Node. Every log also goes to the **Orquestra** output channel.

The models run with the login of the person at the editor: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `CODEX_API_KEY` are removed from their environment unless `ORQUESTRA_ALLOW_API_KEY=1`. Before planning, the tab checks `claude`, `codex` and `gh` without calling a model. The orchestrator works only in local folders that are git repositories, with a clean working tree.

## Operational commands

All commands are in the **Agent Lobby** category of the palette, in addition to the actions in the views.

| Command | Purpose |
| --- | --- |
| Open Chat in Sidebar / Open Chat in New Tab | Open the official integration |
| New Conversation in Tab | Request a new conversation |
| Install Claude Code | Install the official extension, through an explicit action |
| Show Conversations and Changes / Skills / Plugins / Rules / Agents / MCP Servers / Permissions / Hooks / Orchestrator / Settings | Switch the tabs of the Agent Lobby view |
| Show AI Changes | Open the larger panel |
| Refresh Changes | Read the history and review state again |
| Turn On / Turn Off Change Log | Manage Agent Lobby's own hooks |
| Clear Reviewed History | Clear the eligible history, keeping recovery |
| Delete All Local Review Data | Coordinated full cleanup, with confirmation |
| Release Review to Another Window | End the local ownership of the review |
| Recover Locked Review | Take over a released review or recover from an owner proven to have ended |
| Accept / Reject All Pending AI Changes | Review the admitted batch |
| Undo Last Reject | Recover the last batch, keeping the items that cannot be restored |
| Toggle Change Markers in Code | Change the inline presentation |
| Next / Previous AI Change | Navigate through the hunks |
| Accept / Reject the AI's Hunk at Cursor | Decide the hunk under the cursor, with the lens's signature |
| Copy Changes Summary (Markdown) | Copy the visible changes, by request, for a PR description |
| Open the Walkthrough | Open the getting started guide |

## Development and validation

Node.js 22 or later and the project's lockfile are required:

```sh
npm ci --ignore-scripts --no-audit --fund=false
npm run typecheck
npm run lint
npm test
npm run test:orchestrator
npm run test:package
npm audit --audit-level=moderate
npm run package -- --out launcher-for-claude-code.vsix
npm run verify:package -- launcher-for-claude-code.vsix
```

`test:orchestrator` builds and tests the `orquestra` CLI in `orchestrator/`, which has its own `tsconfig.json` and is outside the extension's `typecheck` and `lint`; the tests and what they cover are in the [orchestrator README](../orchestrator/README.md#tests). `typecheck` checks the TypeScript in `src/` and also the JavaScript that ships without compilation: the hook (`tsconfig.hooks.json`, Node types) and the view pages (`tsconfig.webview.json`, DOM types and `types/webview.d.ts`). `lint` covers `src/`, `hooks/` and `media/`.

### README images

The images in `docs/images/` come from the real view pages (`media/*.js` and `*.css`), rendered in a headless Chromium with a demo state, the Dark Modern theme colors and the diffs and labels from `out/` itself:

```sh
npm run compile && node scripts/screenshots.cjs
```

The script finds Chromium in the Playwright cache (`--chrome` points to another one) and uses `ffmpeg` for the GIF. The editor's code lenses do not appear in these images, because they belong to the editor, not to the pages.

### Translation

The Portuguese text stays in the code and is the key; `l10n/en.json` has the English. In the extension, `t('…')` translates at display time and `m('…')` marks phrases in tables built when the module loads (the value goes through `t` when it is used). In the pages, `window.launcherL10n.t` does the same with the dictionary the extension injects. Plurals use `plural(n, '{0} arquivo', '{0} arquivos')`. To check what is left to translate:

```sh
npm run compile && node scripts/l10n-check.cjs
```

The command lists untranslated phrases, unused translations and different `{n}` placeholders; `test/l10n.test.js` fails in the same cases, so a Portuguese phrase changed without updating `l10n/en.json` fails the suite. The manifest uses `package.nls.json` (English, the default) and `package.nls.pt-br.json`.

The `vscode:prepublish` script runs the build, which removes the previous output, compiles with `noEmitOnError` to `out/` (the modules the tests use) and only then bundles the extension into one file, `dist/extension.js`, with esbuild. The same build bundles the `orquestra` CLI into `dist/orchestrator/cli.js`, built for Node 20 and with the quota texts of `orchestrator/fixtures/quota/` embedded, since the package does not carry that folder. The package carries only `dist/`: one file loads faster at activation than dozens of modules. `npm run watch` keeps both up to date for debugging (F5). The package tests use temporary trees, including one without output and another with stale output in `out/` and `dist/`. The verifier inspects the real VSIX, compares its bytes with the current runtime, computes the SHA-256 and rejects unexpected content. `docs/`, tests, scripts, local settings and development dependencies are excluded from the VSIX.

### Host tests

The tests in `test/*.test.js` use real rules and explicit adapters where the editor is not present. To test the Extension Host, build the project and run:

```sh
npm run test:host -- --editor code
npm run test:host -- --editor cursor
npm run test:host -- --editor code --vsix launcher-for-claude-code.vsix --keep
npm run test:host -- --editor cursor --vsix launcher-for-claude-code.vsix --report-dir docs/validacao/host-cursor
```

The runner creates a temporary workspace, profile, extensions folder and Claude configuration. `--vsix` mode installs and exercises the package in that isolated profile, without changing the normal profile and without sending messages to Claude. `--keep` keeps the temporary profile, and failures also keep the folder. `--report-dir` creates a unique `run-*` subfolder for each run, with its reports and logs, keeping earlier runs. The scenario is a trusted synthetic workspace and is not a Restricted Mode test.

The package's capture journey checks the hash of the installed hook against its entry in the VSIX, runs the before and after events with an external Node 22 or later, waits for ingestion through the editor's public lenses and checks a rejection in the document, on disk and in the persisted state. This synthetic file does not get events seeded directly into the log. The reports separate the external Node from the Extension Host's Node and tie the result to the VSIX hash. This procedure exercises the hook directly and is not equivalent to an authenticated conversation or to the hooks being run by Claude's official harness.

In `--vsix` mode, the run also opens the Orchestrator tab command and runs the `orquestra` CLI installed from the VSIX on the editor's own Electron (`ELECTRON_RUN_AS_NODE`), the path the tab takes when there is no `node` on `PATH`: in a temporary git repository, with the fake `claude` of the orchestrator tests, it plans, runs, commits and gets a green test. No model, login or paid service is used; Codex and `gh` point to paths that do not exist.

The create-rejection journey requires a trash on the workspace's file system, because Agent Lobby never deletes permanently. On Linux, when the temporary folder has no trash (`gio` reports "system internal mounts"), point `TMPDIR` to a folder inside the home, for example `TMPDIR=$HOME/.cache/launcher-host npm run test:host -- ...`, and remove it at the end.

In `--vsix` mode, on Windows and Linux, another journey rejects a file the system cannot move to the trash. On Windows, a PowerShell process keeps the file open; on Linux, the folder is read-only. The file must stay intact, with the `trashUnavailable` reason, and the reject must work after the release. It does not run on macOS, where an open file goes to the trash normally.

On macOS, the default paths are the applications in `/Applications`; on Linux, pass `--executable` (for example, `/usr/share/code/code` or `/usr/share/cursor/cursor`). For another installation, use `--executable /path/to/editor`. The CLI path is derived from that installation, and `--cli /path/Resources/app/out/cli.js` overrides it, as long as it belongs to the **same installation**. To download and exercise an exact VS Code version:

```sh
npm run test:host -- --download-version 1.94.0 --vsix launcher-for-claude-code.vsix --report-dir docs/validacao/host-minimum
```

`--download-version` accepts only an exact version, only for VS Code, and cannot be combined with `--executable` or `--cli`. The download uses a temporary cache outside the project. On Linux without a display, run the command with `xvfb-run -a`. The CI matrix includes the VSIX installation and the hook journey on VS Code 1.94.0 on Linux, Windows and macOS, plus typing, Node tests, package tests and audit. Check the checks and evidence of the run for the commit to be distributed.

### Performance evaluation

To measure the conversation listing with synthetic files, run `node scripts/benchmark-sessions.cjs docs/validacao/sessoes.json`. A second argument accepts a known baseline module, for a paired comparison.

The report records five samples with 15, 1,000 and 5,000 files per folder, in two synthetic folders, including missing titles and files beyond the read window. Each combination uses a new process, with one cold and four warm samples. It measures completion, event loop availability, IO calls, bytes read and heap change after explicit GC, and records the module hashes. Process memory and the timer probe include runtime noise and are not an SLA. The operating system cache is not cleared. The listing uses up to eight concurrent stat operations, 10,000 candidates and 256 title reads per call; these limits are not a latency promise.

### Additional contracts

The additional contracts also use the installed VSIX in isolated profiles:

```sh
npm run test:host:contracts -- multi-window --vsix launcher-for-claude-code.vsix --report-dir docs/validacao/janelas
npm run test:host:contracts -- lifecycle --vsix launcher-for-claude-code.vsix --report-dir docs/validacao/lifecycle
npm run test:host:contracts -- official --official-extension /path/to/extension/anthropic.claude-code --vsix launcher-for-claude-code.vsix --report-dir docs/validacao/oficial
```

- **`multi-window`** exercises two real windows, reload, a partial decision and an explicit transfer of writing.
- **`lifecycle`** measures public activation and instantiates the packaged review and conversation list components, with a real context and an observer that forwards calls to the real APIs. It repeats panels, folder switches and disposal during refresh. The list's private provider is exposed only in the test loader, without changing the distributed code, and the real view receives a thousand synthetic sessions. The counters belong to the observed instance and do not represent all the editor's resources.
- **`official`** copies only the program files of the already installed official extension to the temporary folder, queries the isolated CLI's state and checks an open official tab, without sending a message. It also uses the public [`--init-only`](https://code.claude.com/docs/en/hooks#setup) mode to test the executable-and-arguments descriptor on a synthetic Setup event, including error and timeout cases. The Setup event is not equivalent to the PreToolUse/PostToolUse capture events, which are still identified separately.

None of these scenarios proves an authenticated conversation or the hook being run by the model. The CI matrix includes the window and lifecycle contracts. The `official` contract runs every week in the compatibility workflow, which installs the current version of the official extension with `node scripts/install-official-extension.cjs --download-version <version> --extensions-dir <folder>`; locally, it depends on an installation compatible with the system.

### Internal documentation and publishing

The PRDs, specs and implementation records in `docs/` are local and ignored by Git; do not use `git add -f docs/`. The exceptions are `docs/REFERENCE.md` (this reference) and `docs/VERIFICATION.md`, with the Portuguese versions `docs/REFERENCIA.md` and `docs/VERIFICACAO.md`, versioned because the READMEs point to them. When you change one, update the other language. Building a VSIX does not commit, push or publish to the Marketplace or Open VSX.

Publishing is done by the `.github/workflows/release.yml` workflow, triggered by a `vX.Y.Z` tag:

1. Update `version` in `package.json` and `package-lock.json` and replace `## Unreleased` / `## Não publicado` with a `## X.Y.Z — date` section in `CHANGELOG.md` (English) and `CHANGELOG.pt-BR.md`.
2. Check the **Validate extension** checks of the commit on the three systems.
3. Create and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.

The workflow refuses a tag that does not match `package.json` or has no section in either changelog. It repeats the validations and the host test, builds and verifies the VSIX, and publishes it to the Visual Studio Marketplace (secret `VSCE_PAT`) and Open VSX (secret `OVSX_PAT`, where Cursor installs from). A registry without a secret is skipped with a warning. The verified VSIX is attached to a GitHub release, with the notes taken from `CHANGELOG.md`. If the release for the tag already exists (created on the GitHub page), its notes are kept and only the VSIX is replaced. The publish job uses the `release` environment, which may require manual approval in the repository settings.
