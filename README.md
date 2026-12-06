# Ticket Board for Orca

A kanban ticket board inside [Orca](https://orca.dev). Drag a ticket to **In Progress** and its
agent (Claude Code, Codex, Gemini, …) starts in a fresh Git worktree with the ticket as its prompt.
The agent reports back on the ticket: a plan that ticks itself off, progress notes, questions for
you, and a summary. When it finishes, the ticket moves to **Review**.

![The board inside Orca](images/board.png)

## Install

From a terminal:

```sh
orca plugin install DixitRam/orca-ticket-board
```

It is also listed in Orca's community catalog. Add that catalog under **Settings → Plugins**,
then install **Ticket Board** from there.

Orca shows what the plugin can access, and nothing runs until you approve it. You need Orca
1.4.276 or newer.

## Use it

1. Open a project in Orca, then click **Tickets** in the status bar. You can also run
   **Ticket Board: Open board** from the command palette, or use the **Tickets** panel. Each
   project gets its own board.
2. Open **Settings** on the board and pick the **Orca project**. Agent worktrees are created in
   that project. You can also set the board's **Default agent** there.
3. Add tickets to **Backlog** or **Todo**.
4. Drag a ticket to **In Progress**. The plugin creates a worktree named after the ticket and
   starts the agent there, with the ticket's title, description and comments as its prompt.
5. Open the ticket to follow the agent's work in its thread.
6. Review the worktree, then drag the ticket to **Done**.

Moving a finished ticket back to **In Progress** restarts its agent in the same worktree.

## The ticket thread

![A ticket's thread: plan, question, answer and summary](images/thread.png)

The agent's work shows up in the ticket's thread, in order:

- **Plan.** The agent's checklist, which ticks itself off as the agent works.
- **Comments.** The agent's progress notes and yours. A comment you post while the agent is
  running is also typed into the agent's terminal.
- **Questions.** When the agent needs a decision, it asks in the thread, with choices or a text
  box, and waits. Your answer is typed into the agent's terminal.
- **Summary.** What the agent changed, posted when it finishes.

The card also shows the agent's live state from Orca. **Working** shows a dot. **Waiting** or
**blocked** shows **needs you** and sends a desktop notification. **Done** moves the ticket to
**Review**.

## Sessions you started by hand

Every worktree in the board's project that no ticket owns is listed under **Untracked
sessions**. Drag one into a stage to turn it into a ticket linked to that worktree and its
agent. No new agent is started.

## How the agent reports back

Orca's plugin API lets the plugin start agents and follow their status. It has no way for an
agent to send data to a plugin. So the plugin runs a small MCP server, `tickets`, on
`http://127.0.0.1:47821/mcp`, and lists it in its manifest so that every agent Orca starts can
use it. The agent's prompt explains how to use it.

| Tool | What it does |
|---|---|
| `get_ticket` | Read the ticket: description, comments, plan, questions |
| `set_tasks` | Post the plan as a checklist |
| `update_task` | Tick off one item, with a note |
| `post_comment` | Add a progress note to the thread |
| `ask_question` | Ask you a question, then wait for the answer in the terminal |
| `complete_ticket` | Post a summary and move the ticket to Review |

The server only accepts requests from this machine. It refuses requests whose `Host` or
`Origin` is not local, so web pages can't call it.

## Limits

- **Local only.** Boards are stored on this machine, in the plugin's own storage. There is no
  team sync yet.
- **No SSH or WSL agents.** Agents in SSH or WSL workspaces can't reach the local MCP server.
  They still start, but they can't report back.
- **Fixed port.** If port 47821 is already in use, the plugin logs it and agents can't reach
  the tools.
- **Focus switch.** Answering an agent switches Orca to that agent's worktree. Orca only types
  into terminals of the focused worktree.
- **One run per ticket.** Each ticket runs one agent at a time.

## Develop

There is no build step: Orca transpiles the TypeScript when it loads it.

```sh
orca plugin types .        # write Orca's typings to .orca/types (gitignored)
orca plugin validate .
orca plugin test .         # worker tests (mock Orca host + a real MCP round trip)
orca plugin check .        # render the panel and check the editor
orca plugin dev watch .    # load into Orca; reloads on save and prints the logs
```

| Path | What it is |
|---|---|
| `orca-plugin.json` | Manifest: board editor, Tickets panel, status bar item, command, events, MCP server |
| `src/protocol.ts` | The contract between the worker, the editor, the panel and the MCP tools |
| `src/worker/` | Node worker: storage, starting agents and following their status (`runs.ts`), MCP server (`mcp.ts`), untracked sessions (`sessions.ts`) |
| `src/editor/` | The board and ticket thread, plain TypeScript and DOM |
| `src/panel.tsx` | Sidebar overview: running agents, tickets that need you, boards |

On Linux, the Orca CLI may be installed as `orca-ide` when `orca` is already taken by the GNOME
screen reader.

## License

MIT
