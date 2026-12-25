import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { check, fixture, payment, signed, startServer } from './fixture.ts'

test('missing required volume prevents startup before any SQLite writes', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'tomato-no-mount-'))
  try {
    const result = spawnSync(process.execPath, ['src/server.ts'], {
      windowsHide: true,
      timeout: 8000,
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        REQUIRE_DB_MOUNT: 'true',
        DB_PATH: join(temp, 'test.db'),
      },
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Refusing to start without a separate mount/)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('order, payment, idempotency key and pending offer survive a process restart', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tomato-restart-'))
  const env = { DB_PATH: join(dir, 'orders.db'), JWT_SECRET: randomUUID() + randomUUID() }
  try {
    const key = randomUUID()
    let orderId = '',
      offerId = '',
      token = '',
      riderToken = '',
      riderId = '',
      raw = ''
    let basket = {}
    await t.test('commit the payment and wait for a reservation', async (before) => {
      const a = await fixture(before, env)
      await a.ping(a.first)
      const placed = check(await a.create(key))
      orderId = placed.id
      raw = payment(placed)
      check(await a.webhook(raw))
      check(await a.status(orderId, 'ACCEPTED'))
      check(await a.status(orderId, 'READY'))
      offerId = (await a.waitForOffers(a.first))[0].offer_id
      token = a.buyer.token
      riderToken = a.first.token
      riderId = a.first.id
      basket = a.payload
    })
    await t.test('open the same database in another process', async (after) => {
      const url = await startServer(after, env)
      const res = await fetch(url + '/api/orders', {
        method: 'POST',
        body: JSON.stringify(basket),
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token,
          'Idempotency-Key': key,
        },
      })
      assert.equal(res.status, 200)
      const replay = (await res.json()) as { id: string; paid: boolean; status: string }
      assert.equal(replay.id, orderId)
      assert.equal(replay.paid, true)
      assert.equal(replay.status, 'READY')
      const duplicate = await fetch(url + '/api/payments/webhook', {
        method: 'POST',
        body: raw,
        headers: { 'Content-Type': 'application/json', ...signed(raw) },
      })
      assert.equal(duplicate.status, 409)
      await duplicate.body?.cancel()
      const accepted = await fetch(url + '/api/riders/' + riderId + '/offers/' + offerId + '/accept', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + riderToken },
      })
      assert.equal(accepted.status, 200)
      assert.equal(((await accepted.json()) as { rider_id: string }).rider_id, riderId)
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
