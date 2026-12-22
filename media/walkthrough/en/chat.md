# Start with a new conversation

Claude Code loads hooks when a conversation starts. Conversations opened before the change log was turned on are not captured.

In Codex, make sure the hooks were approved in `/hooks`.

After turning on the change log, start a new conversation and ask for a change. The file shows up in **Changes** right after.

If nothing shows up, open **Capture diagnostics** in the panel: it reports whether the hook ran and at which step it stopped.
