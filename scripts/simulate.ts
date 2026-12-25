// Node 24. This client uses the same HTTP endpoints as the evaluator, no database access.
import { createHmac, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'

type Actor = { id: string; token: string }
type Rider = Actor & { capacity: number }
type Fleet = { riders: Rider[]; restaurants: Actor[]; customers: Actor[] }
type Point = { lat: number; lng: number }
type Order = { id: string; total: number; rider_id: string | null; status: string }
type Offer = { offer_id: string; order_id: string }
type Trip = { id: string; customer: Actor; destination: Point; ready: number }
type Load = Trip & { accepted: number; picked: boolean }

const { values } = parseArgs({
  options: {
    benchmark: { type: 'boolean' },
    fast: { type: 'boolean' },
    orders: { type: 'string' },
    riders: { type: 'string' },
  },
})
const base = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '')
const secret = process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test'
const orders = Number(values.orders ?? (values.benchmark ? 300 : 200))
const riders = Number(values.riders ?? 100)
if (![orders, riders].every((n) => Number.isSafeInteger(n) && n > 0)) {
  throw new Error('--orders and --riders must be positive integers')
}

// Compress only the simulation clock in fast mode. The server keeps its real timeouts.
const arrivalsMs = values.fast ? 4_000 : values.benchmark ? 100_000 : 60_000
const pollMs = values.fast ? 400 : 1_000
const pingMs = values.fast ? 1_000 : 5_000
const tripMs = values.fast ? 1_600 : 8_000
const limitMs = values.benchmark ? 120_000 : arrivalsMs + 60_000
// Spread repeated runs across different neighborhoods so an old online fleet rarely competes.
const near = { lat: 19 + Math.random() * 4, lng: 75 + Math.random() * 6 }
const trips = new Map<string, Trip>()
const winners = new Map<string, string>()
const assignmentMs: number[] = []
const peaks = new Map<string, number>()
let delivered = 0,
  pings = 0,
  requests = 0
let start = 0,
  running = true

async function api<T = unknown>(
  path: string,
  actor?: Actor,
  payload?: unknown,
  extra: Record<string, string> = {},
): Promise<T> {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
  requests++
  const response = await fetch(base + '/api' + path, {
    method: body === undefined ? 'GET' : 'POST',
    body,
    signal: AbortSignal.timeout(10_000),
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(actor && { Authorization: `Bearer ${actor.token}` }),
      ...extra,
    },
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${path} returned ${response.status}: ${text.slice(0, 300)}`)
  return JSON.parse(text || 'null') as T
}

function status(id: string, actor: Actor, status: string) {
  return api(`/orders/${id}/status`, actor, { status })
}

async function place(i: number, fleet: Fleet) {
  const customer = fleet.customers[i % fleet.customers.length]!
  const restaurant = fleet.restaurants[i % fleet.restaurants.length]!
  const destination = { lat: near.lat + 0.003, lng: near.lng + 0.001 * Math.sin(i) }
  const order = await api<Order>(
    '/orders',
    customer,
    {
      restaurant_id: restaurant.id,
      total: 200 + (i % 50),
      delivery_location: destination,
    },
    { 'Idempotency-Key': randomUUID() },
  )
  const raw = JSON.stringify({
    id: randomUUID(),
    type: 'payment.succeeded',
    data: { order_id: order.id, amount: order.total },
  })
  const t = Math.floor(Date.now() / 1000)
  const mac = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')
  await api('/payments/webhook', undefined, raw, { 'X-Signature': `t=${t},v1=${mac}` })
  await status(order.id, restaurant, 'ACCEPTED')
  if (trips.has(order.id)) throw new Error('Duplicate order ID ' + order.id)
  trips.set(order.id, { id: order.id, customer, destination, ready: Date.now() })
  await status(order.id, restaurant, 'READY')
}

async function ping(rider: Rider, index: number, load?: Load) {
  // Idle riders circle the kitchen. The first active drop is the route target.
  const angle = index * 2.4 + Date.now() / 20_000
  const radius = 0.0002 + (index / riders) * 0.006
  const progress = load?.picked ? Math.min(1, (Date.now() - load.accepted) / tripMs) : 0
  const location = load
    ? {
        lat: near.lat + (load.destination.lat - near.lat) * progress,
        lng: near.lng + (load.destination.lng - near.lng) * progress,
      }
    : { lat: near.lat + radius * Math.sin(angle), lng: near.lng + radius * Math.cos(angle) }
  await api(`/riders/${rider.id}/location`, rider, location)
  pings++
}

async function drive(rider: Rider, index: number) {
  const path = `/riders/${rider.id}/offers`
  const cargo = new Map<string, Load>()
  let nextPing = start + ((index + 1) * pingMs) / riders
  await sleep((index * pollMs) / riders)
  while (running && delivered < orders && Date.now() - start < limitMs) {
    const now = Date.now()
    if (now >= nextPing) {
      await ping(rider, index, cargo.values().next().value)
      nextPing = now + pingMs
    }
    // A single rider's deliveries finish before accepting new work. Each rider runs independently.
    for (const load of cargo.values()) {
      if (!load.picked) {
        await status(load.id, rider, 'PICKED_UP')
        load.picked = true
      } else if (now - load.accepted >= tripMs) {
        await status(load.id, rider, 'DELIVERED')
        cargo.delete(load.id)
        const actual = await api<Order>('/orders/' + load.id, load.customer)
        if (actual.status !== 'DELIVERED' || actual.rider_id !== rider.id) {
          throw new Error('Delivery or assignment mismatch for ' + load.id)
        }
        delivered++
      }
    }
    const { offers } = await api<{ offers: Offer[] }>(path, rider)
    // Do not cap offers in the client. If the server overbooks, fail the run.
    await Promise.all(
      offers.map(async (offer) => {
        const trip = trips.get(offer.order_id)
        if (!trip) throw new Error('Unexpected order from another fleet: ' + offer.order_id)
        await api(`${path}/${offer.offer_id}/accept`, rider, {})
        const accepted = Date.now()
        assignmentMs.push(accepted - trip.ready)
        const previous = winners.get(trip.id)
        if (previous) throw new Error(`Double assignment ${trip.id}: ${previous}, ${rider.id}`)
        winners.set(trip.id, rider.id)
        cargo.set(trip.id, { ...trip, accepted, picked: false })
        peaks.set(rider.id, Math.max(peaks.get(rider.id) ?? 0, cargo.size))
        if (cargo.size > rider.capacity) throw new Error('Over capacity: ' + rider.id)
      }),
    )
    await sleep(Math.max(0, now + pollMs - Date.now()))
  }
}

async function main() {
  console.log(`${base} • ${riders} riders, ${orders} orders, ${arrivalsMs / 1000}s arrival window`)
  const fleet = await api<Fleet>('/eval/actors', undefined, {
    riders,
    rider_capacity: 2,
    restaurants: 5,
    customers: Math.min(50, orders),
    near,
  })
  if (fleet.riders.length !== riders) throw new Error('Incorrect rider count')
  await Promise.all(fleet.riders.map((rider, i) => ping(rider, i)))

  start = Date.now()
  const report = setInterval(() => {
    console.log(
      `${Math.round((Date.now() - start) / 1000)}s • ready ${trips.size}, assigned ${winners.size}, delivered ${delivered}`,
    )
  }, 5_000)
  try {
    const lanes = Math.min(16, orders)
    const producers = Array.from({ length: lanes }, async (_, lane) => {
      for (let i = lane; i < orders && running; i += lanes) {
        await sleep(Math.max(0, start + (i * arrivalsMs) / orders - Date.now()))
        if (running) await place(i, fleet)
      }
    })
    await Promise.all([...producers, ...fleet.riders.map(drive)])
    const elapsedMs = Date.now() - start
    if (delivered !== orders || winners.size !== orders || elapsedMs > limitMs) {
      throw new Error(
        `Deadline missed: ${winners.size} assigned, ${delivered}/${orders} delivered in ${elapsedMs}ms`,
      )
    }
    assignmentMs.sort((a, b) => a - b)
    const percentile = (q: number) => assignmentMs[Math.ceil(q * orders) - 1]
    console.log(
      JSON.stringify(
        {
          riders,
          orders,
          delivered,
          elapsedMs,
          requests,
          pings,
          peakLoad: Math.max(...peaks.values()),
          doubleAssignments: assignmentMs.length - winners.size,
          capacityViolations: fleet.riders.filter((rider) => (peaks.get(rider.id) ?? 0) > rider.capacity)
            .length,
          readyToAcceptMs: { p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) },
        },
        null,
        2,
      ),
    )
  } finally {
    running = false
    clearInterval(report)
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
