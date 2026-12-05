// The board as a VIEW of the project's Orca sessions: one board per project, opened in one click
// (the pointer file is hidden inside .git/, never in the working tree), and every worktree of the
// project shown: ticket sessions as their tickets, the rest as "Untracked sessions".
import { mkdir, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { Board, RunState, Session, Ticket } from '../protocol'
import { fail, newId, placeInColumn, text } from './store'
import { AGENTS, isActive, startRun, type Ctx } from './runs'

type WorkspaceRow = { id: string; kind: string; name: string; projectId?: string | null; path: string; branch: string | null; hostId: string | null; status?: { state: Session['state'] } }

const listWorkspaces = async (ctx: Ctx): Promise<WorkspaceRow[]> =>
  ((await ctx.orca.host.call('workspace.list', { includeStatus: true })) as { workspaces: WorkspaceRow[] }).workspaces

/** A ticket's run and a workspace.list row may name the same worktree differently; compare loosely. */
const sameWorkspace = (a: string, b: string) => a === b || a.endsWith(`:${b}`) || b.endsWith(`:${a}`)

async function projectOf(ctx: Ctx, projectId: string) {
  const { projects } = await ctx.orca.host.call('project.list', {})
  return projects.find((p) => p.id === projectId) ?? fail('That Orca project is gone', 'not_found')
}

export async function sessionsFor(ctx: Ctx, board: Board, tickets: Ticket[]): Promise<Session[]> {
  if (!board.projectId) return []
  try {
    const project = await projectOf(ctx, board.projectId)
    const owned = tickets.map((t) => t.run?.workspaceId).filter(Boolean) as string[]
    return (await listWorkspaces(ctx))
      .filter((w) => w.kind === 'worktree' && w.projectId === board.projectId && w.path !== project.path)
      .filter((w) => !owned.some((id) => sameWorkspace(id, w.id)))
      .map((w) => ({ workspaceId: w.id, name: w.name, branch: w.branch, state: w.status?.state ?? null }))
  } catch (e) {
    ctx.orca.log(`sessions for ${board.id} failed: ${e}`)
    return []
  }
}

function prefixFrom(name: string, taken: Set<string>): string {
  const base = (name.replace(/[^A-Za-z0-9]/g, '').replace(/^[0-9]+/, '').toUpperCase() || 'TB').slice(0, 4)
  let p = base
  for (let i = 2; taken.has(p); i++) p = `${base}${i}`
  return p
}

/** The focused workspace's project, else the first git project. */
async function focusedProjectId(ctx: Ctx): Promise<string> {
  const context = await ctx.orca.host.call('workspace.readContext', {}).catch(() => null)
  if (context?.workspaceId) {
    const row = (await listWorkspaces(ctx)).find((w) => sameWorkspace(w.id, context.workspaceId!))
    if (row?.projectId) return row.projectId
  }
  const { projects } = await ctx.orca.host.call('project.list', {})
  return (projects.find((p) => p.kind === 'git' && !p.hidden) ?? fail('Add a git project to Orca first', 'not_found')).id
}

export async function openBoard(ctx: Ctx): Promise<{ boardId: string }> {
  const projectId = await focusedProjectId(ctx)
  const project = await projectOf(ctx, projectId)
  if (project.hostId && project.hostId !== 'local') fail('The board opens for local projects only (v1)', 'conflict')
  const boards = await ctx.store.boards()
  const board = boards.find((b) => b.projectId === projectId) ?? (await ctx.store.createBoard(project.name, prefixFrom(project.name, new Set(boards.map((b) => b.keyPrefix))), AGENTS[0]))
  if (!board.projectId) await ctx.store.editBoard(board.id, (b) => void (b.projectId = projectId))
  // Hidden pointer file: inside .git/, so it is never committed and never shows in the tree.
  const dir = join(project.path, '.git', 'ticket-board')
  const file = join(dir, `${project.name.replace(/[^\w.-]+/g, '-')}.board`)
  await mkdir(dir, { recursive: true })
  await writeFile(file, JSON.stringify({ board: board.id }) + '\n')
  const main = (await listWorkspaces(ctx)).find((w) => w.projectId === projectId && w.path === project.path)
  if (!main) fail(`No Orca workspace for ${project.name}'s main checkout`, 'not_found')
  await ctx.orca.host.call('editor.open', { workspaceId: main.id, path: relative(project.path, file) })
  return { boardId: board.id }
}

const RUN_FROM: Record<NonNullable<Session['state']>, RunState> = { working: 'working', permission: 'blocked', done: 'done', active: 'done', inactive: 'done' }

export async function adoptSession(ctx: Ctx, input: { boardId: string; workspaceId: string; stageId: string }): Promise<Ticket> {
  const boardId = text(input.boardId, 'boardId', 40)
  const workspaceId = text(input.workspaceId, 'workspaceId', 300)
  const row = (await listWorkspaces(ctx)).find((w) => w.id === workspaceId) ?? fail('That session is gone', 'not_found')
  const agents = await ctx.orca.host.call('agents.list', { workspaceId }).catch(() => ({ agents: [] as { terminalId: string | null; agent: string | null }[] }))
  const agent = agents.agents.find((a) => a.terminalId)
  const t = await ctx.store.editBoard(boardId, (board, tickets) => {
    if (!board.stages.some((s) => s.id === input.stageId)) fail(`No stage ${input.stageId}`)
    if (tickets.some((x) => x.run && sameWorkspace(x.run.workspaceId, workspaceId))) fail('That session already has a ticket', 'conflict')
    const now = Date.now()
    const ticket: Ticket = {
      id: newId('t_'), boardId, key: `${board.keyPrefix}-${board.nextNumber++}`,
      title: row.name, description: `Session \`${row.name}\`${row.branch ? ` on branch \`${row.branch}\`` : ''}.`,
      stageId: input.stageId, priority: 'none', agent: agent?.agent ?? null, position: 0, createdAt: now, updatedAt: now,
      run: { agent: agent?.agent ?? board.defaultAgent, workspaceId, terminalId: agent?.terminalId ?? null, state: RUN_FROM[row.status?.state ?? 'inactive'], startedAt: now, stateAt: now, endedAt: null },
      comments: [{ id: newId('c_'), author: { kind: 'system' }, markdown: `Linked to session \`${row.name}\`.`, at: now }],
      tasks: [], questions: [], summary: null
    }
    tickets.push(ticket)
    placeInColumn(tickets, ticket)
    return ticket
  })
  const stage = (await ctx.store.load(boardId)).board.stages.find((s) => s.id === t.stageId)
  return stage?.triggersAgent && !isActive(t.run) ? startRun(ctx, t.id) : t
}
