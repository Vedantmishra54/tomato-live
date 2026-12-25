import { parentPort } from 'node:worker_threads'
import { all } from './db.ts'
import { dispatch } from './dispatch.ts'

function tick() {
  const due = all<{ order_id: string }>(
    'SELECT order_id FROM jobs WHERE due<=? ORDER BY due LIMIT 32',
    Date.now(),
  )
  for (const { order_id } of due) {
    const changed = dispatch(order_id)
    if (changed) parentPort!.postMessage({ order: changed })
  }
  setTimeout(tick, due.length === 32 ? 1 : 75)
}
tick()
parentPort!.postMessage({ ready: true })
