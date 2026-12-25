import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHmac, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm, rmdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

export type Actor = { id: string; token: string }
export type Offer = { offer_id: string; order_id: string }
export const near = { lat: 12.9716, lng: 77.5946 }
const secret = 'whsec_tomato_integration_tests'

// Use the deployed interface, including the queue worker and real SQLite locks.
export async function startServer(t: TestContext, overrides: Record<string, string> = {}) {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const address = listener.address()
  assert.ok(address && typeof address === 'object')
  const port = String(address.port)
  const base = 'http://127.0.0.1:' + port
  listener.close()
  await once(listener, 'close')

  const dir = await mkdtemp(join(tmpdir(), 'tomato-test-'))
  const dbPath = join(dir, 'test.db')
  const child = spawn(process.execPath, ['src/server.ts'], {
    cwd: new URL('../', import.meta.url),
    windowsHide: true,
    env: {
      SystemRoot: process.env.SystemRoot,
      PATH: process.env.PATH,
      TEMP: tmpdir(),
      TMP: tmpdir(),
      NODE_ENV: 'test',
      PORT: port,
      DB_PATH: dbPath,
      EVAL_ENABLED: 'true',
      JWT_SECRET: randomUUID() + randomUUID(),
      WEBHOOK_SECRET: secret,
      ...overrides,
    },
  })
  let logs = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => {
      logs = (logs + chunk).slice(-3000)
    })
  }
  const stopped = once(child, 'close')
  t.after(async () => {
    if (child.exitCode === null) child.kill()
    await stopped
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      await rm(dbPath + suffix, { force: true })
    }
    await rmdir(dir)
  })
  const end = Date.now() + 10_000
  while (Date.now() < end && child.exitCode === null) {
    const health = await fetch(base + '/health', { signal: AbortSignal.timeout(800) }).catch(() => null)
    await health?.body?.cancel()
    if (health?.ok) return base
    await sleep(40)
  }
  assert.fail('Server failed to become healthy. ' + logs)
}

export async function eventually<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean) {
  const end = Date.now() + 5000
  do {
    const value = await read()
    if (done(value)) return value
    await sleep(35)
  } while (Date.now() < end)
  assert.fail('Timed out waiting for ' + what)
}

export function signed(raw: string, timestamp = Math.floor(Date.now() / 1000)) {
  const mac = createHmac('sha256', secret)
    .update(timestamp + '.' + raw)
    .digest('hex')
  return { 'X-Signature': 't=' + timestamp + ',v1=' + mac }
}

export function payment(order: { id: string; total: number }) {
  const data = { order_id: order.id, amount: order.total }
  return JSON.stringify({ id: randomUUID(), type: 'payment.succeeded', data }, null, 2) + '\n'
}

type Reply = { status: number; data: any; path: string }

export function check(reply: Reply, errors?: number[]) {
  const { status, data, path } = reply
  assert.ok(
    errors ? errors.includes(status) : status >= 200 && status < 300,
    path +
      ' returned ' +
      status +
      ' ' +
      JSON.stringify(data.error ?? '') +
      ', expected ' +
      (errors ?? '2xx'),
  )
  if (errors) {
    assert.ok(data.error?.code && typeof data.error.code === 'string')
    assert.ok(data.error?.message && typeof data.error.message === 'string')
  }
  return data
}

export function singleWinner(replies: Reply[]) {
  const winners = replies.filter((r) => r.status >= 200 && r.status < 300)
  assert.equal(winners.length, 1, 'statuses: ' + replies.map((r) => r.status).join(', '))
  for (const reply of replies) if (reply !== winners[0]) check(reply, [409])
}

export async function fixture(t: TestContext, env: Record<string, string> = {}, capacity = 2) {
  const base = await startServer(t, env)
  async function request(
    path: string,
    actor?: Actor,
    body?: object | string,
    headers: Record<string, string> = {},
  ) {
    const res = await fetch(base + '/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(actor && { Authorization: 'Bearer ' + actor.token }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(6000),
    })
    assert.match(res.headers.get('content-type') ?? '', /application\/json/, path)
    return { status: res.status, data: await res.json(), path } as Reply
  }

  const actors = check(
    await request('/eval/actors', undefined, {
      riders: 2,
      customers: 2,
      restaurants: 2,
      near,
      rider_capacity: capacity,
    }),
  ) as { riders: (Actor & { capacity: number })[]; customers: Actor[]; restaurants: Actor[] }
  const [buyer, otherBuyer] = actors.customers
  const [kitchen, otherKitchen] = actors.restaurants
  const [first, second] = actors.riders
  assert.equal(first.capacity, capacity)

  const payload = {
    restaurant_id: kitchen.id,
    total: 265,
    delivery_location: { ...near, lat: near.lat + 0.025 },
  }
  const create = (key: string = randomUUID(), customer = buyer, data = payload) =>
    request('/orders', customer, data, { 'Idempotency-Key': key })
  const status = (id: string, status: string, actor = kitchen) =>
    request('/orders/' + id + '/status', actor, { status })
  const order = async (id: string) => check(await request('/orders/' + id, buyer))
  const webhook = (raw: string, headers = signed(raw)) =>
    request('/payments/webhook', undefined, raw, headers)
  async function prepare() {
    const placed = check(await create())
    check(await webhook(payment(placed)))
    check(await status(placed.id, 'ACCEPTED'))
    return placed.id as string
  }
  async function ready() {
    const id = await prepare()
    check(await status(id, 'READY'))
    return id
  }
  const ping = async (rider: Actor, offset = 0) =>
    check(await request('/riders/' + rider.id + '/location', rider, { ...near, lat: near.lat + offset }))
  const offers = async (rider: Actor): Promise<Offer[]> =>
    check(await request('/riders/' + rider.id + '/offers', rider)).offers
  const waitForOffers = (rider: Actor, count = 1) =>
    eventually(
      count + ' offers',
      () => offers(rider),
      (list) => list.length >= count,
    )
  const accept = (rider: Actor, offer: Offer) =>
    request('/riders/' + rider.id + '/offers/' + offer.offer_id + '/accept', rider, {})

  return {
    base,
    request,
    buyer,
    otherBuyer,
    kitchen,
    otherKitchen,
    first,
    second,
    payload,
    create,
    status,
    order,
    webhook,
    prepare,
    ready,
    ping,
    offers,
    waitForOffers,
    accept,
  }
}
