import assert from 'node:assert/strict'
import test from 'node:test'
import { check, fixture } from './fixture.ts'

test('two close deliveries from the same kitchen share one pickup and reserve two slots', async (t) => {
  const a = await fixture(t)
  await a.ping(a.first)
  const ids = await Promise.all([a.ready(), a.ready()])
  const offers = await a.waitForOffers(a.first, 2)
  for (const offer of offers) check(await a.accept(a.first, offer))
  const path = '/riders/' + a.first.id + '/route'
  check(await a.request(path, a.second), [403])
  const { stops } = check(await a.request(path, a.first))
  assert.deepEqual(
    stops.map((x: { type: string }) => x.type),
    ['pickup', 'dropoff', 'dropoff'],
  )
  assert.deepEqual(stops[0].order_ids.sort(), ids.sort())
})

test('insufficient local supply under a backlog widens the search from 5 to 7.5 km', async (t) => {
  const a = await fixture(t)
  await a.ping(a.first, 0.055)
  await Promise.all([a.ready(), a.ready(), a.ready()])
  const [offer] = await a.waitForOffers(a.first)
  const o = await a.order(offer.order_id)
  assert.equal(o.surge, true)
  check(await a.accept(a.first, offer))
})

test('account limiter returns 429 without blocking a different rider at the same IP', async (t) => {
  const a = await fixture(t, { ACCOUNT_RPM: '2' })
  await a.ping(a.first)
  await a.offers(a.first)
  check(await a.request('/riders/' + a.first.id + '/offers', a.first), [429])
  await a.ping(a.second)
})

test('demo provider cannot pay an evaluator order and an ordinary customer cannot access ops', async (t) => {
  const a = await fixture(t)
  const { id } = check(await a.create())
  check(await a.request('/demo/pay', a.buyer, { order_id: id }), [403])
  check(await a.request('/admin/delays', a.buyer), [403])
  assert.equal((await a.order(id)).paid, false)
})

test('OpenAPI includes required routes, a webhook signature, and a streaming response', async (t) => {
  const a = await fixture(t)
  const { paths } = (await (await fetch(a.base + '/docs/json')).json()) as any
  assert.ok(paths['/api/orders'].post)
  assert.ok(paths['/api/eval/actors'].post)
  assert.ok(paths['/api/riders/{id}/offers/{offerId}/accept'].post)
  assert.ok(
    paths['/api/payments/webhook'].post.parameters.some(
      (p: { name: string }) => p.name.toLowerCase() === 'x-signature',
    ),
  )
  assert.ok(paths['/api/orders/{id}/track'].get.responses['200'].content['text/event-stream'])
})
