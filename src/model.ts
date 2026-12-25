import { one, run } from './db.ts'
import { config } from './config.ts'

export type Role = 'restaurant' | 'rider' | 'customer' | 'admin'
export type Actor = { sub: string; role: Role; exp: number }
export type Point = { lat: number; lng: number }
export type Status = 'PLACED' | 'ACCEPTED' | 'READY' | 'PICKED_UP' | 'DELIVERED' | 'CANCELLED'
export type Order = Point & {
  id: string
  customer_id: string
  restaurant_id: string
  rider_id: string | null
  total: number
  paid: number
  status: Status
  created: number
  changed: number
  assigned: number | null
  fingerprint: string
  items: string
  pickup_lat: number
  pickup_lng: number
  fleet: string
}
export type Location = Point & { seen: number }
export class ApiError extends Error {
  statusCode: number
  code: string
  constructor(statusCode: number, code: string, message: string) {
    super(message)
    this.statusCode = statusCode
    this.code = code
  }
}
export function check(
  condition: unknown,
  status: number,
  code: string,
  message: string,
): asserts condition {
  if (!condition) throw new ApiError(status, code, message)
}
export function order(id: string) {
  const row = one<Order>(
    `SELECT o.*,a.lat pickup_lat,a.lng pickup_lng,a.fleet
    FROM orders o JOIN actors a ON o.restaurant_id=a.id WHERE o.id=?`,
    id,
  )
  check(row, 404, 'ORDER_NOT_FOUND', 'Order not found.')
  return row
}
export function viewable(id: string, user: Actor) {
  const row = order(id)
  check(
    user.role === 'admin' || [row.customer_id, row.restaurant_id, row.rider_id].includes(user.sub),
    403,
    'FORBIDDEN',
    'This order belongs to another account.',
  )
  return row
}
export function record(id: string, kind: string, detail: string | null = null) {
  run('INSERT INTO events(order_id,kind,at,detail) VALUES(?,?,?,?)', id, kind, Date.now(), detail)
}

export const pickup = (o: Order): Point => ({ lat: o.pickup_lat, lng: o.pickup_lng })
export function distance(a: Point, b: Point) {
  const rad = Math.PI / 180
  const h =
    Math.sin(((a.lat - b.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((a.lng - b.lng) * rad) / 2) ** 2
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, h)))
}
export function location(id: string | null) {
  if (id) return one<Location>('SELECT lat,lng,seen FROM locations WHERE rider_id=?', id)
}
export function isOnline(l: Location | undefined, now = Date.now()) {
  return !!l && now - l.seen < config.onlineMs
}
