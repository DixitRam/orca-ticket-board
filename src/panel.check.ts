// `orca plugin check` renders the panel once per scenario. `fresh` asks the real worker; `busy`
// stubs overview.get so the populated layout is checked without seeding worker storage.
import { defineCheck } from 'orca/testing'
import type { Overview } from './protocol'

const busy: Overview = {
  boards: [{ id: 'b_1', name: 'Payments' }, { id: 'b_2', name: 'Docs site' }],
  running: [
    { boardId: 'b_1', key: 'PAY-12', title: 'Retry failed webhooks', state: 'working', agent: 'claude' },
    { boardId: 'b_2', key: 'DOC-3', title: 'Fix broken links', state: 'starting', agent: 'codex' }
  ],
  needsYou: [
    { boardId: 'b_1', key: 'PAY-9', title: 'Which currency for refunds?', reason: 'question' },
    { boardId: 'b_1', key: 'PAY-7', title: 'Idempotency keys', reason: 'review' }
  ]
}

export default defineCheck({
  fresh: {},
  busy: { requests: { 'overview.get': () => busy } }
})
