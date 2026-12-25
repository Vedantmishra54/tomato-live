import { randomUUID } from 'node:crypto'
import { all, atomic, one, run } from './db.ts'
import { config } from './config.ts'
import {
  check,
  distance,
  isOnline,
  location,
  order,
  pickup,
  record,
  type Order,
  type Point,
} from './model.ts'

type Candidate = Point & { rider_id: string; last_try: number | null; free: number }
type Job = { order_id: string; due: number; attempts: number }

// A bounding box narrows the R-tree scan. Haversine removes corner false positives.
// At the antimeridian the longitude filter opens up to include wrapped neighbors.
function candidates(o: Order, now: number, radius: number) {
  const center = pickup(o)
  const dy = radius / 111_000
  const dx = dy / Math.max(0.000001, Math.cos(((Math.abs(center.lat) + dy) * Math.PI) / 180))
  const span = Math.abs(center.lng) + dx >= 180 ? 360 : dx
  return all<Candidate>(
    `SELECT l.rider_id,l.lat,l.lng,
    (SELECT MAX(expires) FROM offers WHERE order_id=? AND rider_id=l.rider_id) last_try,
    a.capacity-(SELECT count(*) FROM offers WHERE rider_id=l.rider_id AND state IN ('OPEN','ACCEPTED')) free
    FROM geo g CROSS JOIN locations l ON g.k=l.k JOIN actors a ON a.id=l.rider_id
    WHERE g.north>=? AND g.south<=? AND g.east>=? AND g.west<=?
      AND l.seen>? AND a.fleet=?`,
    o.id,
    center.lat - dy,
    center.lat + dy,
    center.lng - span,
    center.lng + span,
    now - config.onlineMs,
    o.fleet,
  )
    .filter((c) => c.free > 0)
    .map((c) => ({ ...c, meters: distance(center, c) }))
    .filter((c) => c.meters <= radius)
    .sort(
      (a, b) =>
        (a.last_try ?? 0) - (b.last_try ?? 0) ||
        a.meters - b.meters ||
        a.rider_id.localeCompare(b.rider_id),
    )
}

// Called exclusively from the worker. A stale SELECT in another worker cannot
// take the same job because the due time is rechecked under the write lock.
export function dispatch(id: string) {
  return atomic(() => {
    const now = Date.now()
    const job = one<Job>('SELECT * FROM jobs WHERE order_id=? AND due<=?', id, now)
    if (!job) return
    const o = order(id)
    if (o.status !== 'READY' || o.rider_id) {
      run('DELETE FROM jobs WHERE order_id=?', id)
      return
    }
    if (
      run("UPDATE offers SET state='EXPIRED' WHERE order_id=? AND state='OPEN' AND expires<=?", id, now)
    )
      record(id, 'OFFER_EXPIRED')

    // A restaurant with at least three unassigned orders and insufficient
    // local seats can recruit from an extra 50% radius. Prefer untried riders.
    const demand = one<{ n: number }>(
      `SELECT count(*) n FROM orders WHERE
      restaurant_id=? AND status='READY' AND rider_id IS NULL`,
      o.restaurant_id,
    )!.n
    const pool = candidates(o, now, config.radius)
    const supply = pool.reduce((n, c) => n + c.free, 0)
    const surge = demand >= 3 && demand > supply
    const rider =
      surge && !pool.some((c) => c.last_try === null)
        ? candidates(o, now, config.radius * 1.5)[0]
        : pool[0]
    if (!rider) {
      const retry = Math.min(1500, 200 * 2 ** Math.min(3, job.attempts))
      run(
        'UPDATE jobs SET due=?,attempts=attempts+1,surge=? WHERE order_id=?',
        now + retry,
        Number(surge),
        id,
      )
      return
    }
    const expires = now + config.offerMs
    run(
      `INSERT INTO offers(id,order_id,rider_id,expires,state,distance_m)
      VALUES(?,?,?,?,'OPEN',?)`,
      randomUUID(),
      id,
      rider.rider_id,
      expires,
      Math.round(rider.meters),
    )
    run('UPDATE jobs SET due=?,attempts=attempts+1,surge=? WHERE order_id=?', expires, Number(surge), id)
    record(id, surge ? 'SURGE_OFFER' : 'OFFERED', rider.rider_id)
    return id
  })
}

export function available(rider: string) {
  if (!isOnline(location(rider))) return []
  return all<{ offer_id: string; order_id: string; expires_at: number; distance_m: number }>(
    `SELECT id offer_id,order_id,expires expires_at,distance_m FROM offers
     WHERE rider_id=? AND state='OPEN' AND expires>? ORDER BY expires`,
    rider,
    Date.now(),
  )
}

export function accept(rider: string, offerId: string) {
  return atomic(() => {
    const offer = one<{ order_id: string; state: string; expires: number }>(
      'SELECT * FROM offers WHERE id=? AND rider_id=?',
      offerId,
      rider,
    )
    check(offer, 404, 'OFFER_NOT_FOUND', 'No such offer for this rider.')
    const now = Date.now()
    check(
      offer.state === 'OPEN' && offer.expires > now,
      409,
      'OFFER_CLOSED',
      'Offer expired or already claimed.',
    )
    check(isOnline(location(rider), now), 409, 'OFFLINE', 'Send a fresh location before accepting.')
    // Convert a reserved slot to a delivery. No new slot is allocated here.
    const won = run(
      `UPDATE orders SET rider_id=?,assigned=? WHERE id=? AND status='READY' AND rider_id IS NULL`,
      rider,
      now,
      offer.order_id,
    )
    check(won, 409, 'ALREADY_ASSIGNED', 'Order is no longer available.')
    run("UPDATE offers SET state='ACCEPTED' WHERE id=?", offerId)
    run('DELETE FROM jobs WHERE order_id=?', offer.order_id)
    record(offer.order_id, 'ASSIGNED', rider)
    return offer.order_id
  })
}

// One pickup for nearby drops. Compare both drop sequences to minimize distance.
// A rider can have more than two slots, but only a compatible pair is batched.
export function route(rider: string) {
  const active = all<{ id: string }>(
    `SELECT id FROM orders WHERE rider_id=? AND status IN ('READY','PICKED_UP')
    ORDER BY assigned,id`,
    rider,
  ).map((row) => order(row.id))
  const stops: { type: 'pickup' | 'dropoff'; order_ids: string[]; location: Point }[] = []
  while (active.length) {
    const first = active.shift()!
    const batch = [first]
    const buddy = active.findIndex(
      (o) =>
        o.restaurant_id === first.restaurant_id &&
        o.status === first.status &&
        distance(first, o) <= 2000,
    )
    if (buddy >= 0) batch.push(...active.splice(buddy, 1))
    const start = first.status === 'READY' ? pickup(first) : (location(rider) ?? pickup(first))
    if (first.status === 'READY')
      stops.push({ type: 'pickup', order_ids: batch.map((o) => o.id), location: start })
    batch.sort((a, b) => distance(start, a) - distance(start, b))
    for (const o of batch)
      stops.push({ type: 'dropoff', order_ids: [o.id], location: { lat: o.lat, lng: o.lng } })
  }
  return { stops }
}
