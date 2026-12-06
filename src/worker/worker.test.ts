// The worker over a mock host: board + tickets, agent start, status → Review, comments typed into
// the terminal, and one MCP round trip against the real HTTP server (on a free port).
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { Ticket } from '../protocol'
import * as main from './index'

process.env.TICKET_BOARD_MCP_PORT = '0'

async function setup() {
  const host = mockHost({
    results: {
      'workspace.create': () => ({ workspaceId: 'ws-1', terminalId: 'term-1' }),
      'terminal.sendText': () => ({ accepted: true }),
      'notifications.show': () => ({ delivered: true }),
      'statusBar.update': () => ({ ok: true })
    }
  })
  const worker = await mountWorker(main, { host })
  const snap = await worker.request('board.create', { name: 'Tickets', keyPrefix: 'tb' })
  await worker.request('board.update', { boardId: snap.board.id, patch: { projectId: 'proj-1' } })
  const ticket = await worker.request('ticket.create', { boardId: snap.board.id, title: 'Fix the login bug!', description: 'It 500s.' })
  return { host, worker, boardId: snap.board.id, ticket }
}

test('creates a board and a ticket', async () => {
  const { worker, boardId, ticket } = await setup()
  assert.equal(ticket.key, 'TB-1')
  assert.equal(ticket.stageId, 'backlog')
  const snap = await worker.request('board.get', { boardId })
  assert.deepEqual(snap.board.stages.map((s) => s.name), ['Backlog', 'Todo', 'In Progress', 'Review', 'Done'])
  assert.equal(snap.board.nextNumber, 2)
  assert.equal(snap.tickets.length, 1)
  assert.equal(snap.agents[0], 'claude')
  assert.ok(worker.posts.some((p) => p.event === 'board.changed'))
  assert.ok(worker.posts.some((p) => p.event === 'overview.changed'))
  await assert.rejects(worker.request('board.create', { name: 'Again', keyPrefix: 'TB' }), /already uses/)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('moving into In Progress needs a project', async () => {
  const host = mockHost({ results: { 'statusBar.update': () => ({ ok: true }) } })
  const worker = await mountWorker(main, { host })
  const snap = await worker.request('board.create', { name: 'B', keyPrefix: 'NP' })
  const t = await worker.request('ticket.create', { boardId: snap.board.id, title: 'x' })
  await assert.rejects(worker.request('ticket.move', { ticketId: t.id, stageId: 'progress' }), /Pick a project/)
  assert.equal(host.callsOf('workspace.create').length, 0)
  await worker.deactivate()
})

test('In Progress starts the agent; done moves it to Review; comments reach the terminal', async () => {
  const { host, worker, ticket } = await setup()
  const moved = await worker.request('ticket.move', { ticketId: ticket.id, stageId: 'progress' })
  const [params] = host.callsOf('workspace.create') as { projectId: string; name: string; agent: string; prompt: string }[]
  assert.equal(params.projectId, 'proj-1')
  assert.equal(params.name, 'tb-1-fix-the-login-bug')
  assert.equal(params.agent, 'claude')
  assert.match(params.prompt, /TB-1/)
  assert.match(params.prompt, /It 500s\./)
  assert.match(params.prompt, /set_tasks/)
  assert.equal(moved.run?.state, 'starting')
  assert.equal(moved.run?.workspaceId, 'ws-1')
  assert.equal(moved.run?.terminalId, 'term-1')

  // A second trigger while active starts nothing.
  await worker.request('run.start', { ticketId: ticket.id })
  assert.equal(host.callsOf('workspace.create').length, 1)

  const status = (state: 'working' | 'blocked' | 'waiting' | 'done') =>
    worker.emit('agent.status.changed', { workspaceId: 'ws-1', paneKey: 'p1', terminalId: 'term-1', state, receivedAt: Date.now() })
  // Orca's idle `done` right after launch (before the prompt lands) must not finish the run.
  await status('done')
  const early = (await worker.request('board.get', { boardId: ticket.boardId })).tickets.find((x) => x.id === ticket.id) as Ticket
  assert.equal(early.run?.state, 'starting')
  assert.equal(early.stageId, 'progress')
  await status('working')
  await worker.request('ticket.comment', { ticketId: ticket.id, markdown: 'Also check\nthe logout page' })
  assert.deepEqual(host.callsOf('terminal.sendText'), [
    { terminalId: 'term-1', text: '[Ticket TB-1] Comment: Also check the logout page', enter: true }
  ])

  // Unknown terminals are ignored.
  await worker.emit('agent.status.changed', { workspaceId: 'other', paneKey: 'p9', terminalId: 'term-9', state: 'done', receivedAt: Date.now() })

  await status('done')
  const snap = await worker.request('board.get', { boardId: ticket.boardId })
  const t = snap.tickets.find((x) => x.id === ticket.id) as Ticket
  assert.equal(t.run?.state, 'done')
  assert.equal(t.stageId, 'review')
  assert.ok(host.callsOf('notifications.show').length >= 1)
  const overview = await worker.request('overview.get')
  assert.deepEqual(overview.needsYou.map((n) => n.reason), ['review'])

  // Back to In Progress after done: rerun in the SAME worktree, no new one.
  await worker.request('ticket.move', { ticketId: ticket.id, stageId: 'progress' })
  assert.equal(host.callsOf('workspace.create').length, 1)
  assert.equal(host.callsOf('agent.launch').length, 1)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('MCP: initialize and set_tasks over HTTP', async () => {
  const { worker, ticket } = await setup()
  await new Promise((r) => setTimeout(r, 50))
  const port = worker.logs.map((l) => /MCP listening on 127\.0\.0\.1:(\d+)/.exec(l)?.[1]).find(Boolean)
  assert.ok(port, `no listen log in ${JSON.stringify(worker.logs)}`)
  const url = `http://127.0.0.1:${port}/mcp`
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body) })

  const init = await (await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } })).json()
  assert.equal(init.result.protocolVersion, '2025-03-26')
  assert.deepEqual(init.result.capabilities, { tools: {} })
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202)

  const list = await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()
  assert.ok(list.result.tools.some((t: { name: string }) => t.name === 'set_tasks'))

  const call = await (
    await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'set_tasks', arguments: { key: 'tb-1', items: [{ title: 'Reproduce' }, { title: 'Fix', status: 'doing' }] } } })
  ).json()
  assert.equal(call.result.isError, undefined)
  const snap = await worker.request('board.get', { boardId: ticket.boardId })
  assert.deepEqual(snap.tickets[0].tasks.map((t) => [t.title, t.status]), [['Reproduce', 'todo'], ['Fix', 'doing']])

  const bad = await (await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'post_comment', arguments: { key: 'ZZ-9', markdown: 'hi' } } })).json()
  assert.equal(bad.result.isError, true)
  assert.match(bad.result.content[0].text, /No ticket ZZ-9/)

  assert.equal((await fetch(url)).status, 405)
  assert.equal((await post({ jsonrpc: '2.0', id: 5, method: 'ping' }, { origin: 'https://evil.example' })).status, 403)
  await worker.deactivate()
})

test('untracked sessions show on the board; dragging one in makes it a ticket', async () => {
  const host = mockHost({
    results: {
      'project.list': () => ({ projects: [{ id: 'proj-1', name: 'app', kind: 'git', hostId: 'local', path: '/r/app' }], truncated: false }),
      'workspace.list': () => ({
        workspaces: [
          { id: 'w-main', kind: 'worktree', name: 'main', projectId: 'proj-1', path: '/r/app', branch: 'main', hostId: 'local' },
          { id: 'w-fix', kind: 'worktree', name: 'fix-login', projectId: 'proj-1', path: '/w/fix', branch: 'me/fix-login', hostId: 'local', status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: null } },
          { id: 'w-other', kind: 'worktree', name: 'x', projectId: 'proj-2', path: '/w/x', branch: 'x', hostId: 'local' }
        ],
        truncated: false
      }),
      'agents.list': () => ({ agents: [{ terminalId: 'term-9', title: null, agent: 'codex', state: 'working', stateStartedAt: 0 }] }),
      'statusBar.update': () => ({ ok: true })
    }
  })
  const worker = await mountWorker(main, { host })
  const { board } = await worker.request('board.create', { name: 'App', keyPrefix: 'APP' })
  await worker.request('board.update', { boardId: board.id, patch: { projectId: 'proj-1' } })
  const snap = await worker.request('board.get', { boardId: board.id })
  assert.deepEqual(snap.sessions.map((s) => s.name), ['fix-login']) // main checkout and other projects left out

  const t = await worker.request('session.adopt', { boardId: board.id, workspaceId: 'w-fix', stageId: 'progress' })
  assert.equal(t.title, 'fix-login')
  assert.deepEqual([t.run?.workspaceId, t.run?.terminalId, t.run?.agent, t.run?.state], ['w-fix', 'term-9', 'codex', 'working'])
  assert.equal(host.callsOf('workspace.create').length, 0) // already running: no new agent
  assert.deepEqual((await worker.request('board.get', { boardId: board.id })).sessions, [])
  await worker.deactivate()
})

test('prompts and typed comments stay within Orca’s 4096-character limit', async () => {
  const { host, worker, ticket } = await setup()
  try {
  await worker.request('ticket.update', { ticketId: ticket.id, patch: { description: 'x'.repeat(10_000) } })
  await worker.request('ticket.move', { ticketId: ticket.id, stageId: 'progress' })
  const [{ prompt }] = host.callsOf('workspace.create') as { prompt: string }[]
  assert.ok(prompt.length <= 4096, `prompt is ${prompt.length}`)
  assert.match(prompt, /call get_ticket key="TB-1"/)
  assert.match(prompt, /complete_ticket/) // instructions survive the cut

  await worker.emit('agent.status.changed', { workspaceId: 'ws-1', paneKey: 'p1', terminalId: 'term-1', state: 'working', receivedAt: Date.now() })
  await worker.request('ticket.comment', { ticketId: ticket.id, markdown: 'y'.repeat(6000) })
  const [{ text }] = host.callsOf('terminal.sendText') as { text: string }[]
  assert.ok(text.length <= 4096, `typed text is ${text.length}`)
  assert.match(text, /get_ticket/)
  } finally {
    await worker.deactivate() // closes the MCP server even when an assert fails
  }
})
