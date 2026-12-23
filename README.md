# Session Inbox

One place to see every ongoing Claude job and what it needs from you: Claude Code
sessions (cloud, phone, desktop, terminal) plus chat and Cowork tasks that post to
your task board.

- A **button row above the prompt** shows how many things are waiting on you, with
  an **Inbox** button that opens the panel.
- The **Inbox panel** groups everything into Waiting on you, Failed, Ready to review,
  Working and Done. Tap a title to jump to it.
- It refreshes every minute and **notifies you** when something starts waiting on
  you, fails, or is ready to review.
- `/inbox` opens the panel too.

## Install

At the prompt of a Claude Code session:

```
/plugin install session-inbox --marketplace dudsterthegrey/claude-task-monitor
```

Answer `y` to add the marketplace, then pick a scope (user scope puts it in every
session on that computer).

From a shell:

```
claude plugin install session-inbox --marketplace dudsterthegrey/claude-task-monitor
```

## Where the data comes from

- Claude Code sessions: the `claude-code-remote` MCP server's `list_sessions` tool,
  available in Claude Code cloud sessions.
- Chats and Cowork: a private task board artifact read with the `claude-artifacts`
  connector. Set the `board` option to your board's slug (UUID): `/config` in a
  session, or from a shell:

  ```
  echo '{"board":"<your-board-slug>"}' | claude plugin configure session-inbox@session-inbox --values-stdin
  ```

  Leave it empty to show Claude Code sessions only.
