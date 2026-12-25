import { all, one } from './db.ts'
import { order, viewable, type Actor, type Order } from './model.ts'
import { snapshot } from './tracking.ts'

// A small supervised nearest-centroid intent model. Train from labeled examples
// at startup. Character trigrams handle spelling variants without a remote model.
const samples = {
  delay: [
    'why is it late',
    'why is my order delayed',
    'why is it taking so long',
    'what is the hold up',
    'late delivery',
    'still waiting for food',
    'what is causing the delay',
    'food abhi tak kyu nahi aaya',
  ],
  tracking: [
    'where is my order',
    'track my food',
    'where is the rider',
    'is it delivered',
    'what is the eta',
    'how far away',
    'when will my dinner arrive',
    'order status',
    'mera order kahan hai',
  ],
}
type Vector = Map<string, number>
function vector(text: string) {
  const v: Vector = new Map()
  for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    const padded = ' ' + word + ' '
    for (let i = 0; i < word.length; i++) {
      const key = padded.slice(i, i + 3)
      v.set(key, (v.get(key) ?? 0) + 1)
    }
  }
  const norm = Math.hypot(...v.values()) || 1
  for (const [k, x] of v) v.set(k, x / norm)
  return v
}
const centroids = {
  delay: vector(samples.delay.join(' ')),
  tracking: vector(samples.tracking.join(' ')),
}
function intentOf(question: string) {
  const q = vector(question)
  function similarity(center: Vector) {
    let score = 0
    for (const [k, x] of q) score += x * (center.get(k) ?? 0)
    return score
  }
  return similarity(centroids.delay) > similarity(centroids.tracking) ? 'delay' : 'tracking'
}

function classify(o: Order, s: ReturnType<typeof snapshot>) {
  const elapsed = Date.now() - o.changed
  if (o.status === 'DELIVERED' || o.status === 'CANCELLED') return 'CLOSED'
  if (!o.paid) return 'PAYMENT_PENDING'
  if (o.status === 'PLACED') return 'RESTAURANT_CONFIRMATION'
  if (o.status === 'ACCEPTED') return elapsed > 600_000 ? 'PREPARATION_OVERRUN' : 'PREPARING'
  if (!o.rider_id) {
    if (one("SELECT 1 FROM offers WHERE order_id=? AND state='OPEN' AND expires>?", o.id, Date.now()))
      return 'AWAITING_RIDER_RESPONSE'
    const job = one<{ attempts: number }>('SELECT attempts FROM jobs WHERE order_id=?', o.id)
    return job?.attempts ? 'RIDER_SHORTAGE' : 'DISPATCH_PENDING'
  }
  if (!s.rider_online) return 'STALE_LOCATION'
  if (o.status === 'READY') return 'AWAITING_PICKUP'
  return 'IN_TRANSIT'
}
const facts = {
  CLOSED: 'The order is closed.',
  PAYMENT_PENDING: 'Payment has not been confirmed.',
  RESTAURANT_CONFIRMATION: 'The restaurant has not confirmed the paid order yet.',
  PREPARING: 'The restaurant is preparing your order.',
  PREPARATION_OVERRUN: 'The restaurant has not marked the order ready after 10 minutes.',
  AWAITING_RIDER_RESPONSE: 'A delivery offer is awaiting a rider’s response.',
  DISPATCH_PENDING: 'The dispatcher is looking for an available rider.',
  RIDER_SHORTAGE: 'The last search found no free nearby rider. Dispatch will retry.',
  STALE_LOCATION: 'The assigned rider’s location has gone stale. A fresh ETA is unavailable.',
  AWAITING_PICKUP: 'A rider is assigned. Pickup has not been confirmed.',
  IN_TRANSIT: 'Your rider has picked up the order.',
}

export function ask(user: Actor, id: string, question: string) {
  const tool_calls: { name: string; order_id: string }[] = []
  function invoke<T>(name: string, fn: () => T) {
    const result = fn()
    tool_calls.push({ name, order_id: id })
    return result
  }
  const intent = intentOf(question)
  const o = invoke('get_order', () => viewable(id, user))
  const s = invoke('get_tracking', () => snapshot(o))
  const reason = invoke('classify_delay', () => classify(o, s))
  const parts = ['Order status is ' + s.status + '.', facts[reason]]
  if (intent === 'delay' && reason !== 'CLOSED') {
    const evidence = invoke('get_stage_history', () =>
      one<{ at: number }>(
        'SELECT at FROM events WHERE order_id=? AND kind=? ORDER BY seq DESC LIMIT 1',
        id,
        s.status,
      ),
    )
    if (evidence)
      parts.push(
        'Time in this stage: ' +
          Math.floor((Date.now() - evidence.at) / 60_000) +
          ' min. No other cause is confirmed.',
      )
  }
  if (s.paid && !s.eta_stale && s.eta_seconds > 0)
    parts.push('Estimated arrival in ' + s.eta_minutes + ' min.')
  return {
    answer: parts.join(' '),
    intent,
    order_id: id,
    status: s.status,
    delay_reason: reason,
    eta_seconds: s.eta_seconds,
    tool_calls,
  }
}

export function operations() {
  const orders = all<{ id: string }>(
    `SELECT id FROM orders WHERE status NOT IN ('CANCELLED','DELIVERED') ORDER BY changed LIMIT 200`,
  )
  return {
    orders: orders.map((row) => {
      const o = order(row.id)
      const s = snapshot(o)
      return {
        order_id: o.id,
        status: o.status,
        delay_reason: classify(o, s),
        stage_seconds: Math.floor((Date.now() - o.changed) / 1000),
        surge: s.surge,
      }
    }),
  }
}
