// Sidebar glance: what needs you, what is running, which boards exist. Data comes from the
// worker (overview.get + overview.changed, see src/protocol.ts).
import { atom, Badge, Button, EmptyState, Heading, List, ListItem, plugin, read, Row, set, Stack, Text, type PanelContext } from 'orca'
import type { Overview, RunState } from './protocol'

const overview = atom<Overview | null>(null)
const failed = atom<string | null>(null)

const REASON = { question: 'Question for you', blocked: 'Agent blocked', review: 'Ready for review' } as const
const STATE: Record<RunState, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  starting: { label: 'starting', tone: 'success' },
  working: { label: 'working', tone: 'success' },
  blocked: { label: 'needs you', tone: 'warning' },
  waiting: { label: 'needs you', tone: 'warning' },
  done: { label: 'done', tone: 'neutral' },
  error: { label: 'error', tone: 'danger' }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('overview.changed', (next) => set(overview, next)))
  plugin.request('overview.get').then(
    (next) => set(overview, next),
    (e: { code?: string; message?: string }) => set(failed, `${e?.code ?? 'error'}: ${e?.message ?? String(e)}`)
  )
}

export default function Panel() {
  const o = read(overview)
  const error = read(failed)
  if (!o) {
    return error ? <EmptyState title="Could not load tickets" description={error} icon="warning" /> : <Text muted>Loading…</Text>
  }
  const boardName = (id: string) => o.boards.find((b) => b.id === id)?.name ?? ''
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Row justify="between">
          <Heading>Needs you</Heading>
          <Badge tone={o.needsYou.length ? 'warning' : 'neutral'}>{o.needsYou.length}</Badge>
        </Row>
        {o.needsYou.length ? (
          <List label="Needs you">
            {o.needsYou.map((n) => (
              <ListItem key={`${n.boardId}:${n.key}`} title={`${n.key} ${n.title}`} description={`${REASON[n.reason]} · ${boardName(n.boardId)}`} icon={n.reason === 'review' ? 'check' : 'warning'} />
            ))}
          </List>
        ) : (
          <Text muted size="sm">Nothing waiting on you.</Text>
        )}
      </Stack>
      <Stack gap="xs">
        <Row justify="between">
          <Heading>Running</Heading>
          <Badge tone={o.running.length ? 'success' : 'neutral'}>{o.running.length}</Badge>
        </Row>
        {o.running.length ? (
          <List label="Running agents">
            {o.running.map((r) => (
              <ListItem key={`${r.boardId}:${r.key}`} title={`${r.key} ${r.title}`} description={`${r.agent} · ${STATE[r.state].label} · ${boardName(r.boardId)}`} icon="agent">
                <Badge tone={STATE[r.state].tone}>{STATE[r.state].label}</Badge>
              </ListItem>
            ))}
          </List>
        ) : (
          <Text muted size="sm">No agents running.</Text>
        )}
      </Stack>
      <Stack gap="xs">
        <Heading>Boards</Heading>
        {o.boards.length ? (
          <List label="Boards">
            {o.boards.map((b) => (
              <ListItem key={b.id} title={b.name} icon="layers" />
            ))}
          </List>
        ) : null}
        <Button icon="layers" onPress={() => void plugin.request('board.open').catch(() => {})}>
          Open board for this project
        </Button>
        <Text muted size="xs">Also in the status bar and the command palette (Ticket Board: Open board).</Text>
      </Stack>
    </Stack>
  )
}
