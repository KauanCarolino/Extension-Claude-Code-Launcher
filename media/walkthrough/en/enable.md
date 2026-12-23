# How the change log works

For Claude Code, the launcher adds hooks to the project's `.claude/settings.local.json`. On every edit (Edit, Write, MultiEdit, NotebookEdit), the hook keeps the content from before and after.

For Codex, start the extension before enabling the change log, approve the hooks from `.codex/hooks.json` in `/hooks` and keep command capture enabled.

- **Observation only:** the hook never approves or blocks a tool.
- **Requirement:** the `node` command must be on your `PATH`.
- **Privacy:** files such as `.env` and private keys are not copied. Review the exclusions in **Settings › Launcher for Claude Code & Codex**.
- **Local storage:** everything stays on your disk; nothing is sent to external services.

Changes made by terminal commands, MCP tools and generators are reviewed too, marked as **Changed by a command**. The hook records the state of the project when you send a request and compares it at the end of the reply. To turn this off, use the `claudeCodeLauncher.captureCommandChanges` setting.
