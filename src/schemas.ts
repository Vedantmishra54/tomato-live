import { Type as T } from '@sinclair/typebox'

export const id = T.String({ minLength: 1, maxLength: 128, pattern: '^\\S+$' })
const money = T.Integer({ minimum: 1, maximum: 100_000_000 })
export const point = T.Object(
  {
    lat: T.Number({ minimum: -90, maximum: 90 }),
    lng: T.Number({ minimum: -180, maximum: 180 }),
  },
  { additionalProperties: false },
)
export const identity = T.Object({ id })
export const orderRef = T.Object({ order_id: id })
const count = T.Integer({ minimum: 0, maximum: 500 })
export const seed = T.Object(
  {
    riders: count,
    restaurants: count,
    customers: count,
    near: point,
    rider_capacity: T.Optional(T.Integer({ minimum: 1, maximum: 10 })),
  },
  { additionalProperties: false },
)
const line = T.Object(
  {
    name: T.String({ minLength: 1, maxLength: 120 }),
    quantity: T.Integer({ minimum: 1, maximum: 999 }),
    price: money,
  },
  { additionalProperties: false },
)
export const basket = T.Object(
  {
    restaurant_id: id,
    total: T.Optional(money),
    items: T.Optional(T.Array(line, { minItems: 1, maxItems: 100 })),
    delivery_location: T.Optional(point),
  },
  {
    additionalProperties: false,
    description:
      'Use a positive total, items with integer prices, or both. When both are supplied they must agree.',
  },
)
const status = T.Union(
  ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'].map((s) => T.Literal(s)),
)
export const change = T.Object({ status }, { additionalProperties: false })
export const ask = T.Object(
  { order_id: id, question: T.String({ minLength: 1, maxLength: 600, pattern: '\\S' }) },
  { additionalProperties: false },
)
export const webhook = T.Object(
  {
    id,
    type: T.Literal('payment.succeeded'),
    data: T.Object({ order_id: id, amount: money }, { additionalProperties: false }),
  },
  { additionalProperties: false },
)
export const idem = T.Object({
  'idempotency-key': T.String({ minLength: 1, maxLength: 200, pattern: '\\S' }),
})
export const signed = T.Object({
  'x-signature': T.String({
    description: 't=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>',
  }),
})
const nullable = (schema: import('@sinclair/typebox').TSchema) => T.Union([schema, T.Null()])
export const snapshot = T.Object({
  id,
  status,
  total: money,
  paid: T.Boolean(),
  items: T.Array(line),
  customer_id: id,
  restaurant_id: id,
  rider_id: nullable(id),
  pickup_location: point,
  delivery_location: point,
  rider_location: nullable(point),
  rider_online: T.Boolean(),
  last_ping_at: nullable(T.Number()),
  eta_seconds: T.Integer(),
  eta_minutes: T.Integer(),
  eta_at: nullable(T.String()),
  eta_stale: T.Boolean(),
  surge: T.Boolean(),
  created_at: T.Number(),
  updated_at: T.Number(),
})
const token = T.String()
export const actors = T.Object({
  riders: T.Array(T.Object({ id, token, capacity: T.Integer() })),
  restaurants: T.Array(T.Object({ id, token })),
  customers: T.Array(T.Object({ id, token })),
  near: T.Optional(point),
})
export const offers = T.Object({
  offers: T.Array(
    T.Object({ offer_id: id, order_id: id, expires_at: T.Number(), distance_m: T.Number() }),
  ),
})
export const answer = T.Object({
  answer: T.String(),
  intent: T.String(),
  status,
  order_id: id,
  delay_reason: T.String(),
  eta_seconds: T.Integer(),
  tool_calls: T.Array(T.Object({ name: T.String(), order_id: id })),
})
export const error = T.Object({ error: T.Object({ code: T.String(), message: T.String() }) })
