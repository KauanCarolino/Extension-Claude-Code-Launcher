# Why a new conversation

For Codex, start the extension before enabling the change log. Approve the hooks from `.codex/hooks.json` in `/hooks` and keep command capture enabled.

Claude Code reads hooks when a conversation starts. A conversation that was already open before you turned on the change log records nothing.

After turning it on, start a new conversation and ask for any edit. The file shows up in **Changes** right after.

If nothing shows up, open **Capture diagnostics** in the panel: it tells you whether the hook ran and at which step it stopped.
