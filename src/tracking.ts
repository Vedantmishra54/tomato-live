import type { ServerResponse } from 'node:http'
import { all, one } from './db.ts'
import { distance, isOnline, location, order, pickup, type Order } from './model.ts'
import { route } from './dispatch.ts'

export function snapshot(o: Order) {
  const now = Date.now()
  const terminal = o.status === 'DELIVERED' || o.status === 'CANCELLED'
  const pos = terminal ? undefined : location(o.rider_id)
  const online = isOnline(pos, now)
  const job =
    o.status === 'READY' && !o.rider_id
      ? one<{ surge: number }>('SELECT surge FROM jobs WHERE order_id=?', o.id)
      : undefined
  let meters = distance(pickup(o), o)
  let seconds = 0
  if (o.status === 'PLACED' || o.status === 'ACCEPTED')
    seconds += Math.max(0, 600 - (now - o.created) / 1000)
  if (o.rider_id && pos) {
    // Include intermediate pickups and drops in this order's route estimate.
    meters = 0
    let last = { lat: pos.lat, lng: pos.lng }
    for (const stop of route(o.rider_id).stops) {
      meters += distance(last, stop.location)
      last = stop.location
      if (stop.type === 'dropoff' && stop.order_ids.includes(o.id)) break
      seconds += stop.type === 'pickup' ? 60 : 45
    }
  } else seconds += job?.surge ? 240 : 120
  // 1.25 road-distance multiplier, 20 km/h average travel speed, 30s handoff.
  const eta = terminal ? 0 : Math.ceil(seconds + (meters * 1.25) / 5.56 + 30)
  return {
    id: o.id,
    status: o.status,
    total: o.total,
    paid: Boolean(o.paid),
    restaurant_id: o.restaurant_id,
    customer_id: o.customer_id,
    rider_id: o.rider_id,
    pickup_location: pickup(o),
    delivery_location: { lat: o.lat, lng: o.lng },
    items: JSON.parse(o.items),
    rider_location: online ? { lat: pos!.lat, lng: pos!.lng } : null,
    rider_online: online,
    last_ping_at: pos?.seen ?? null,
    eta_seconds: eta,
    eta_minutes: Math.ceil(eta / 60),
    eta_at: terminal ? null : new Date(now + eta * 1000).toISOString(),
    eta_stale: !!o.rider_id && !terminal && !online,
    surge: Boolean(job?.surge),
    created_at: o.created,
    updated_at: Math.max(o.changed, o.assigned ?? 0),
  }
}

const subscriptions = new Map<string, Set<ServerResponse>>()
export function publish(id: string) {
  const listeners = subscriptions.get(id)
  if (!listeners?.size) return
  const data = snapshot(order(id))
  const frame = 'data: ' + JSON.stringify(data) + '\n\n'
  for (const stream of listeners) {
    if (!stream.write(frame) || data.status === 'DELIVERED' || data.status === 'CANCELLED') stream.end()
  }
}
export function moved(rider: string) {
  if (!subscriptions.size) return
  for (const { id } of all<{ id: string }>(
    `SELECT id FROM orders WHERE rider_id=? AND status IN ('READY','PICKED_UP')`,
    rider,
  ))
    publish(id)
}
export function streamOrder(id: string, response: ServerResponse, exp: number) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'private, no-cache, no-transform',
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  })
  if (!subscriptions.has(id)) subscriptions.set(id, new Set())
  const group = subscriptions.get(id)!
  group.add(response)
  const expiry = setTimeout(() => response.end(), Math.max(0, exp * 1000 - Date.now()))
  response.on('close', () => {
    clearTimeout(expiry)
    group.delete(response)
    if (!group.size) subscriptions.delete(id)
  })
  publish(id)
}
// Refresh ETAs, detect silent riders, and keep reverse proxies from idling out.
setInterval(() => {
  for (const id of subscriptions.keys()) publish(id)
}, 10_000).unref()
