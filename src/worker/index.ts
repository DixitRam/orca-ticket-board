// The Ticket Board worker: boards and tickets for the editor and panel, agent runs, the MCP server.
// Its status bar item keeps it running while the plugin is enabled (the MCP server needs that).
import type { Server } from 'node:http'
import type { OrcaWorkerApi } from 'orca/worker'
import { MCP_PORT, type Board, type BoardSnapshot, type Overview, type Priority, type Stage, type Ticket } from '../protocol'
import { createStore, fail, newId, placeInColumn, text } from './store'
import { AGENTS, isActive, listProjects, onAgentStatus, onWorkspaceRemoved, openRun, startRun, typeToAgent, type Ctx } from './runs'
import { startMcpServer } from './mcp'
import { adoptSession, openBoard, sessionsFor } from './sessions'

const PRIORITIES: Priority[] = ['none', 'low', 'medium', 'high', 'urgent']
const STATUS_ITEM = 'agents'
let server: Server | null = null

const agentId = (v: unknown) => text(v, 'agent', 40)
const priority = (v: unknown): Priority => (PRIORITIES.includes(v as Priority) ? (v as Priority) : fail(`priority must be one of ${PRIORITIES.join(', ')}`))

function stagesFrom(v: unknown): Stage[] {
  if (!Array.isArray(v) || !v.length || v.length > 20) fail('stages must be 1 to 20 columns')
  const stages = v.map((s: Record<string, unknown>, i) => ({
    id: text(s?.id, `stages[${i}].id`, 40),
    name: text(s?.name, `stages[${i}].name`, 60),
    ...(s?.triggersAgent ? { triggersAgent: true } : {}),
    ...(s?.isReview ? { isReview: true } : {}),
    ...(s?.isDone ? { isDone: true } : {})
  }))
  if (new Set(stages.map((s) => s.id)).size !== stages.length) fail('stage ids must be unique')
  return stages
}

export function overviewOf(all: { board: Board; tickets: Ticket[] }[]): Overview {
  const o: Overview = { boards: [], running: [], needsYou: [] }
  for (const { board, tickets } of all) {
    o.boards.push({ id: board.id, name: board.name })
    for (const t of tickets) {
      const base = { boardId: board.id, key: t.key, title: t.title }
      if (isActive(t.run)) o.running.push({ ...base, state: t.run!.state, agent: t.run!.agent })
      const reason = t.questions.some((q) => q.status === 'open')
        ? 'question'
        : t.run && isActive(t.run) && (t.run.state === 'blocked' || t.run.state === 'waiting')
          ? 'blocked'
          : board.stages.find((s) => s.id === t.stageId)?.isReview
            ? 'review'
            : null
      if (reason) o.needsYou.push({ ...base, reason })
    }
  }
  return o
}

export default function activate(orca: OrcaWorkerApi): void {
  const ctx: Ctx = { orca, store: null as never }

  async function refreshOverview(): Promise<Overview> {
    const o = overviewOf(await ctx.store.all())
    orca.panels.post('overview.changed', o)
    const need = o.needsYou.length
    await orca.host
      .call('statusBar.update', {
        id: STATUS_ITEM,
        text: `${o.running.length} running · ${need} need${need === 1 ? 's' : ''} you`,
        tone: need ? 'warning' : o.running.length ? 'accent' : 'neutral'
      })
      .catch(() => {}) // desktop app only
    return o
  }

  ctx.store = createStore(orca.storage, (boardId, ticket) => {
    orca.panels.post('board.changed', ticket ? { boardId, ticket } : { boardId })
    refreshOverview().catch((e) => orca.log(`overview failed: ${e}`))
  })
  const { store } = ctx

  const snapshot = async (boardId: string): Promise<BoardSnapshot> => {
    const { board, tickets } = await store.load(boardId)
    return { board, tickets, sessions: await sessionsFor(ctx, board, tickets), agents: AGENTS }
  }
  const byId = (ticketId: unknown) => {
    const id = text(ticketId, 'ticketId', 40)
    return (t: Ticket) => t.id === id
  }

  orca.panels.handle('board.create', async ({ name, keyPrefix }) => {
    const prefix = text(keyPrefix, 'keyPrefix', 10).toUpperCase()
    if (!/^[A-Z][A-Z0-9]*$/.test(prefix)) fail('keyPrefix must be letters and digits, starting with a letter')
    const board = await store.createBoard(text(name, 'name', 80), prefix, AGENTS[0])
    return snapshot(board.id)
  })

  orca.panels.handle('board.get', ({ boardId }) => snapshot(text(boardId, 'boardId', 40)))

  orca.panels.handle('board.update', async ({ boardId, patch }) => {
    const id = text(boardId, 'boardId', 40)
    await store.editBoard(id, (board, tickets) => {
      if (patch.name !== undefined) board.name = text(patch.name, 'name', 80)
      if (patch.projectId !== undefined) board.projectId = patch.projectId === null ? null : text(patch.projectId, 'projectId', 200)
      if (patch.defaultAgent !== undefined) board.defaultAgent = agentId(patch.defaultAgent)
      if (patch.stages !== undefined) {
        board.stages = stagesFrom(patch.stages)
        // Tickets in a removed column land in the first one.
        for (const t of tickets) if (!board.stages.some((s) => s.id === t.stageId)) {
          t.stageId = board.stages[0].id
          placeInColumn(tickets, t)
        }
      }
    })
    return snapshot(id)
  })

  orca.panels.handle('projects.list', () => listProjects(ctx))

  orca.panels.handle('ticket.create', async (input) => {
    const title = text(input.title, 'title', 300)
    const description = text(input.description, 'description', 50000, true)
    return store.editBoard(text(input.boardId, 'boardId', 40), (board, tickets) => {
      const stageId = input.stageId ?? board.stages[0].id
      if (!board.stages.some((s) => s.id === stageId)) fail(`No stage ${stageId}`)
      const now = Date.now()
      const t: Ticket = {
        id: newId('t_'),
        boardId: board.id,
        key: `${board.keyPrefix}-${board.nextNumber++}`,
        title,
        description,
        stageId,
        priority: input.priority === undefined ? 'none' : priority(input.priority),
        agent: input.agent ? agentId(input.agent) : null,
        position: 0,
        createdAt: now,
        updatedAt: now,
        run: null,
        comments: [],
        tasks: [],
        questions: [],
        summary: null
      }
      tickets.push(t)
      placeInColumn(tickets, t)
      return t
    })
  })

  orca.panels.handle('ticket.update', ({ ticketId, patch }) =>
    store.editTicket(byId(ticketId), (t) => {
      if (patch.title !== undefined) t.title = text(patch.title, 'title', 300)
      if (patch.description !== undefined) t.description = text(patch.description, 'description', 50000, true)
      if (patch.priority !== undefined) t.priority = priority(patch.priority)
      if (patch.agent !== undefined) t.agent = patch.agent ? agentId(patch.agent) : null
      return t
    })
  )

  orca.panels.handle('ticket.move', async ({ ticketId, stageId, position }) => {
    const start = await store.editTicket(byId(ticketId), (t, board, tickets) => {
      const stage = board.stages.find((s) => s.id === stageId) ?? fail(`No stage ${stageId}`)
      const entering = !!stage.triggersAgent && t.stageId !== stage.id && !isActive(t.run)
      if (entering && !board.projectId) fail(`Pick a project for board "${board.name}" before moving tickets to ${stage.name}`, 'conflict')
      t.stageId = stage.id
      placeInColumn(tickets, t, typeof position === 'number' ? position : undefined)
      return { ticket: t, entering }
    })
    return start.entering ? startRun(ctx, start.ticket.id) : start.ticket
  })

  orca.panels.handle('ticket.delete', async ({ ticketId }) => {
    await store.editTicket(byId(ticketId), (t, _board, tickets) => {
      tickets.splice(tickets.indexOf(t), 1)
      tickets.filter((x) => x.stageId === t.stageId).sort((a, b) => a.position - b.position).forEach((x, i) => (x.position = i))
    })
    return { ok: true as const }
  })

  orca.panels.handle('ticket.comment', async ({ ticketId, markdown }) => {
    const md = text(markdown, 'markdown', 20000)
    const t = await store.editTicket(byId(ticketId), (t) => {
      t.comments.push({ id: newId('c_'), author: { kind: 'person' }, markdown: md, at: Date.now() })
      return t
    })
    await typeToAgent(ctx, t, `Comment: ${md}`)
    return t
  })

  orca.panels.handle('question.answer', async ({ ticketId, questionId, choice, text: answerText }) => {
    let title = ''
    const answer = { choice: text(choice, 'choice', 200, true), text: text(answerText, 'text', 20000, true) }
    const t = await store.editTicket(byId(ticketId), (t) => {
      const q = t.questions.find((x) => x.id === questionId) ?? fail('No such question', 'not_found')
      if (q.status !== 'open') fail('That question is already answered', 'conflict')
      if (answer.choice && q.options.length && !q.options.includes(answer.choice)) fail(`Choice must be one of: ${q.options.join(', ')}`)
      if (!answer.choice && !answer.text) fail('Pick a choice or write an answer')
      if (answer.text && !q.allowText) fail('This question takes one of its choices only')
      q.status = 'answered'
      q.answer = { ...(answer.choice ? { choice: answer.choice } : {}), ...(answer.text ? { text: answer.text } : {}), at: Date.now() }
      title = q.title
      return t
    })
    await typeToAgent(ctx, t, `Answer to '${title}': ${[answer.choice, answer.text].filter(Boolean).join(' — ')}`)
    return t
  })

  orca.panels.handle('run.start', ({ ticketId }) => startRun(ctx, text(ticketId, 'ticketId', 40)))

  orca.panels.handle('run.open', async ({ ticketId }) => {
    const match = byId(ticketId)
    for (const { tickets } of await store.all()) {
      const t = tickets.find(match)
      if (t) {
        await openRun(ctx, t)
        return { ok: true as const }
      }
    }
    fail('No such ticket', 'not_found')
  })

  orca.panels.handle('overview.get', async () => overviewOf(await store.all()))

  orca.panels.handle('board.open', () => openBoard(ctx))
  orca.panels.handle('session.adopt', (input) => adoptSession(ctx, input))
  orca.commands.register('open', async () => {
    await openBoard(ctx)
    return 'Ticket board opened'
  })

  // Sessions are part of every board: tell open boards when they change.
  const sessionsChanged = async () => {
    for (const b of await store.boards()) orca.panels.post('board.changed', { boardId: b.id })
  }
  orca.events.on('agent.status.changed', async (e) => {
    await onAgentStatus(ctx, e)
    await sessionsChanged()
  })
  orca.events.on('workspace.removed', async (e) => {
    await onWorkspaceRemoved(ctx, e)
    await sessionsChanged()
  })
  orca.events.on('workspace.created', sessionsChanged)

  // Tests set TICKET_BOARD_MCP_PORT=0 to get a free port; Orca's worker env never has it.
  const port = process.env.TICKET_BOARD_MCP_PORT ? Number(process.env.TICKET_BOARD_MCP_PORT) : MCP_PORT
  server = startMcpServer(ctx, port)
  refreshOverview().catch(() => {})
}

export function deactivate(): Promise<void> {
  return new Promise((resolve) => {
    if (!server) return resolve()
    server.close(() => resolve())
    server.closeAllConnections?.()
    server = null
  })
}
