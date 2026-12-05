// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import type { Overview } from './protocol'
import * as panel from './panel'

const empty: Overview = { boards: [], running: [], needsYou: [] }

test('shows the overview and follows overview.changed', async () => {
  const host = mockHost({ requests: { 'overview.get': () => empty } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Nothing waiting on you.' }))

  await view.post('overview.changed', {
    boards: [{ id: 'b_1', name: 'Payments' }],
    running: [{ boardId: 'b_1', key: 'PAY-1', title: 'Ship it', state: 'working', agent: 'claude' }],
    needsYou: [{ boardId: 'b_1', key: 'PAY-2', title: 'Pick one', reason: 'question' }]
  })
  assert.ok(view.find({ label: 'PAY-1 Ship it' }))
  assert.ok(view.find({ label: 'PAY-2 Pick one' }))
  assert.ok(view.find({ label: 'Payments' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
