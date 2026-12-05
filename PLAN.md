# Ticket Board for Orca — plan

Our flow, inside Orca: a kanban board of tickets. Moving a ticket to **In Progress** starts its
agent (Claude Code, Codex, …) in a fresh git worktree. The agent works on the ticket and reports
back on it: a comment, a checklist, a question for you. When it finishes, the ticket moves to
**Review**. You review the worktree/PR, then drag it to **Done**.

Inspired by our TaskManager (`~/Projects/ticket-tracker`): same board/ticket/thread/tasklist/question
ideas, none of its code.

## Decisions (v1)

| | Choice | Why |
|---|---|---|
| Data | Worker-owned, `orca.storage` (local per machine) | No server. Team sync later. |
| Board UI | Custom editor on `*.board` files, full-width editor tab | Columns need width. File holds only `{"board":"b_…"}`. |
| Glance UI | Sidebar panel `Tickets` (components UI): running agents, needs-you, boards | |
| Agent start | `workspace.create({projectId, name, agent, prompt})` | One call: worktree + agent + prompt. |
| Agent status | `agent.status.changed` → `run.state`; `done` → Review stage + notification; `blocked`/`waiting` → needs-you | Free from Orca, no agent cooperation. |
| Agent → ticket | MCP server `tickets` served by the worker on `127.0.0.1:47821` (Streamable HTTP, stateless JSON-RPC, no deps) | Contributed via `mcpServers`, so every agent Orca launches gets it. |
| Person → agent | Comment / question answer typed into the run's terminal (`terminal.sendText`) | Agent gets it as a new prompt. |
| Worker lifetime | One `statusBarItems` entry ("2 running · 1 needs you") keeps the worker alive | Needed for the MCP server + events. |

Known ceilings (v1): local only (SSH/WSL workspaces can't reach 127.0.0.1 MCP); fixed port; one
run per ticket; no team sharing.

## Layout

```
orca-plugin.json          manifest (done, validates)
src/protocol.ts           THE contract: data model, requests, events, MCP tools (done)
src/worker/index.ts       activate(): handlers, events, status bar         ← Agent A
src/worker/store.ts       boards/tickets in orca.storage                    ← Agent A
src/worker/runs.ts        start agent, map agent.status.changed → tickets   ← Agent A
src/worker/mcp.ts         node:http MCP server (initialize, tools/list, tools/call) ← Agent A
src/worker/*.test.ts      orca/testing mockHost tests                       ← Agent A
src/editor/index.html     the board (kanban, ticket drawer, create)         ← Agent B
src/editor/*.ts|css       vanilla TS + DOM, no network, --orca-* theme vars ← Agent B
src/panel.tsx             sidebar overview (components UI)                  ← Agent B
templates/empty.board     {"board":null}
```

## Flow

1. File → New ticket board → `X.board` opens in the board editor → editor sees `board:null` →
   asks name/prefix → `board.create` → writes id into the file.
2. Board settings: pick Orca project (`projects.list`) and default agent.
3. Create tickets in Backlog/Todo. Drag across columns (`ticket.move`).
4. Drop on **In Progress** → worker `workspace.create` with the prompt (ticket + MCP instructions)
   → `run = {state:'starting'}` → card shows live state; "Open" focuses the terminal.
5. Agent calls MCP `set_tasks`, `post_comment`, `ask_question` → ticket updates live.
   Question → card "❓ needs you" → answer in drawer → typed into terminal.
6. Agent calls `complete_ticket` or Orca reports `done` → ticket → Review, notification.
7. Person reviews in the worktree, drags to Done.

## Phases

1. **Build (parallel)**: A = worker + MCP + tests. B = editor + panel. Both against `protocol.ts`.
2. **Integrate**: `orca-ide plugin validate . && orca-ide plugin test . && orca-ide plugin check .`,
   `orca-ide plugin shot`, fix gaps.
3. **Live test (you)**: `orca-ide plugin dev load . --approve <fp>`, run one real ticket end to end.
4. Later: team sync server, per-stage agent/prompt templates, PR link on Review, SSH support.
