import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'

function integer(name: string, fallback: number) {
  const n = Number(process.env[name] ?? fallback)
  if (!Number.isSafeInteger(n) || n < 1) throw Error('Invalid ' + name)
  return n
}

const production = process.env.NODE_ENV === 'production'
if (production && (!process.env.JWT_SECRET || !process.env.WEBHOOK_SECRET))
  throw Error('Set JWT_SECRET and WEBHOOK_SECRET in production.')
if (process.env.JWT_SECRET !== undefined && process.env.JWT_SECRET.length < 32)
  throw Error('Use at least 32 random characters for JWT_SECRET.')

export const config = {
  port: integer('PORT', 3000),
  host: process.env.HOST ?? (production ? '0.0.0.0' : '127.0.0.1'),
  path: resolve(process.env.DB_PATH || 'data/tomato.sqlite'),
  eval: process.env.EVAL_ENABLED === 'true',
  jwt: process.env.JWT_SECRET || randomBytes(32).toString('hex'),
  webhook: process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test',
  offerMs: integer('OFFER_TTL_MS', 30_000),
  onlineMs: integer('RIDER_TTL_MS', 60_000),
  radius: integer('RADIUS_METERS', 5000),
  accountLimit: integer('ACCOUNT_RPM', 1800),
  proxyHops: process.env.PROXY_HOPS ? integer('PROXY_HOPS', 1) : (false as const),
}
