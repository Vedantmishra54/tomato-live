import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { once } from 'node:events'
import Fastify, { type FastifyRequest, type FastifyError } from 'fastify'
import jwt from '@fastify/jwt'
import rateLimit from '@fastify/rate-limit'
import swagger from '@fastify/swagger'
import { Type as T, type Static } from '@sinclair/typebox'
import { config } from './config.ts'
import { migrate, run, all } from './db.ts'
import { order, viewable, check, ApiError, type Actor, type Point, type Status } from './model.ts'
import { place, transition, type Basket } from './orders.ts'
import { accept, available, route } from './dispatch.ts'
import { settle, signature, type Payment } from './payments.ts'
import { snapshot, publish, streamOrder, moved } from './tracking.ts'
import { ask, operations } from './support.ts'
import { createActors } from './actors.ts'
import * as S from './schemas.ts'

declare module '@fastify/jwt' {
  interface FastifyJWT {
    user: Actor
  }
}
declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer
  }
}

migrate()
const app = Fastify({
  logger: { level: 'warn' },
  bodyLimit: 65536,
  trustProxy: (_address, hop) => hop < Number(config.proxyHops),
  ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
})
await app.register(jwt, { secret: config.jwt, verify: { algorithms: ['HS256'] } })
await app.register(swagger, {
  openapi: {
    info: {
      title: 'Tomato Live',
      version: '1.0.0',
      description:
        'Create actors in evaluation mode, paste a JWT in Authorize, and switch roles between calls. Prices are whole rupees. Timestamps are epoch milliseconds except webhook t (seconds).',
    },
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    },
  },
})
// Serve only these bundled files. A request path never becomes a filesystem path.
const hidden = { schema: { hide: true } }
function asset(path: string, file: string, mime: string) {
  const bytes = readFileSync(new URL(file, import.meta.url))
  app.get(path, hidden, (_req, reply) => reply.type(mime).send(bytes))
}
asset('/', '../public/index.html', 'text/html; charset=utf-8')
asset('/app.js', '../public/app.js', 'text/javascript')
asset('/map.js', '../public/map.js', 'text/javascript')
asset('/styles.css', '../public/styles.css', 'text/css')
asset('/docs', '../public/docs.html', 'text/html; charset=utf-8')
asset('/docs/ui.css', '../node_modules/swagger-ui-dist/swagger-ui.css', 'text/css')
asset('/docs/ui.js', '../node_modules/swagger-ui-dist/swagger-ui-bundle.js', 'text/javascript')
app.get('/docs/', hidden, (_req, reply) => reply.redirect('/docs'))
app.get('/docs/json', hidden, async () => app.swagger())

// Authenticate before the per-account limiter. A public IP budget also covers
// unauthenticated requests, including invalid JWTs.
await app.register(rateLimit, { max: 60_000, timeWindow: '1 minute', cache: 10_000 })
const actorLimit = app.createRateLimit({
  max: config.accountLimit,
  timeWindow: '1 minute',
  keyGenerator: (req) => req.user.sub,
})
const auth = async (req: FastifyRequest) => {
  try {
    await req.jwtVerify()
  } catch {
    throw new ApiError(401, 'UNAUTHORIZED', 'Valid bearer token required.')
  }
}
const secure = {
  onRequest: auth,
  preHandler: async (req: FastifyRequest, reply: import('fastify').FastifyReply) => {
    const limit = await actorLimit(req)
    if (!limit.isAllowed && limit.isExceeded) {
      reply.header('retry-after', String(limit.ttlInSeconds))
      throw new ApiError(429, 'RATE_LIMITED', 'Too many requests for this account.')
    }
  },
}
const bearer = [{ bearerAuth: [] }]
const idOf = (req: FastifyRequest) => (req.params as { id: string }).id
function riderSelf(req: FastifyRequest) {
  check(
    req.user.role === 'rider' && req.user.sub === idOf(req),
    403,
    'FORBIDDEN',
    'Only this rider may perform that action.',
  )
  return req.user.sub
}
function role(req: FastifyRequest, name: Actor['role']) {
  check(req.user.role === name, 403, 'FORBIDDEN', 'Requires the ' + name + ' role.')
}

// Preserve the exact octets signed by the provider. No JSON reserialization.
app.removeContentTypeParser('application/json')
const parseJson = app.getDefaultJsonParser('error', 'error')
app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
  req.rawBody = Buffer.isBuffer(body) ? body : Buffer.from(body)
  if (!body.length && (req.url.endsWith('/accept') || req.url === '/api/demo/actors'))
    return done(null, {})
  parseJson(req, body.toString('utf8'), done)
})
app.setErrorHandler((err: FastifyError, req, reply) => {
  const status = err.statusCode && err.statusCode >= 400 && err.statusCode <= 599 ? err.statusCode : 500
  if (status >= 500) req.log.error({ err, requestId: req.id }, 'request failed')
  const code =
    status === 429 ? 'RATE_LIMITED' : status >= 500 ? 'INTERNAL' : (err.code ?? 'INVALID_REQUEST')
  const message = status >= 500 ? 'Internal server error.' : err.message
  reply.code(status).send({ error: { code, message } })
})
app.setNotFoundHandler((_req, reply) =>
  reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Unknown route.' } }),
)
app.addHook('onRoute', (opts) => {
  if (opts.url.startsWith('/api/') && opts.schema)
    opts.schema.response = { ...(opts.schema.response as object), '4xx': S.error }
})
app.get('/health', { schema: { tags: ['System'], summary: 'API and worker readiness' } }, async () => ({
  status: 'ok',
  demo_enabled: config.eval,
}))

if (config.eval) {
  app.post(
    '/api/eval/actors',
    {
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['Evaluation'],
        summary: 'Create test actors and JWTs. Ping each rider to go online.',
        body: S.seed,
        response: { 200: S.actors },
      },
    },
    async (req) => createActors(app, req.body as Static<typeof S.seed>),
  )
  app.post(
    '/api/demo/actors',
    {
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        tags: ['Evaluation'],
        summary: 'Isolated walkthrough fleet',
        response: { 200: S.actors },
      },
    },
    async () => {
      const near = { lat: 12.9716, lng: 77.5946 }
      return {
        ...createActors(app, { riders: 1, customers: 1, restaurants: 1, near }, 'demo-' + randomUUID()),
        near,
      }
    },
  )
  app.post(
    '/api/demo/pay',
    {
      ...secure,
      schema: {
        tags: ['Evaluation'],
        security: bearer,
        summary: 'Mock provider for an isolated demo order',
        body: S.orderRef,
        response: { 200: S.snapshot },
      },
    },
    async (req) => {
      role(req, 'customer')
      const o = viewable((req.body as { order_id: string }).order_id, req.user)
      check(
        o.fleet.startsWith('demo-'),
        403,
        'NOT_DEMO',
        'Only walkthrough orders can use the demo provider.',
      )
      const event: Payment = {
        id: randomUUID(),
        type: 'payment.succeeded',
        data: { order_id: o.id, amount: o.total },
      }
      const t = String(Math.floor(Date.now() / 1000))
      const raw = Buffer.from(JSON.stringify(event))
      settle(event, raw, 't=' + t + ',v1=' + signature(raw, t).toString('hex'))
      publish(o.id)
      return snapshot(order(o.id))
    },
  )
}

app.post(
  '/api/orders',
  {
    ...secure,
    schema: {
      tags: ['Orders'],
      security: bearer,
      summary: 'Customer • place once per key',
      headers: S.idem,
      body: S.basket,
      response: { 200: S.snapshot, 201: S.snapshot },
    },
  },
  async (req, reply) => {
    role(req, 'customer')
    const result = place(req.user, req.headers['idempotency-key'] as string, req.body as Basket)
    return reply.code(result.created ? 201 : 200).send(snapshot(order(result.id)))
  },
)

app.post(
  '/api/payments/webhook',
  {
    schema: {
      tags: ['Payments'],
      summary: 'Verify a signed payment.succeeded event. Replays return 409.',
      headers: S.signed,
      body: S.webhook,
      response: { 200: T.Object({ order_id: S.id, paid: T.Boolean() }) },
    },
  },
  async (req) => {
    const id = settle(req.body as Payment, req.rawBody!, req.headers['x-signature'] as string)
    publish(id)
    return { order_id: id, paid: true }
  },
)

app.post(
  '/api/orders/:id/status',
  {
    ...secure,
    schema: {
      tags: ['Orders'],
      security: bearer,
      params: S.identity,
      body: S.change,
      summary: 'Restaurant accepts and marks ready. Assigned rider picks up and delivers.',
      response: { 200: S.snapshot },
    },
  },
  async (req) => {
    const o = transition(idOf(req), (req.body as { status: Status }).status, req.user)
    publish(o.id)
    return snapshot(o)
  },
)
app.get(
  '/api/orders/:id',
  {
    ...secure,
    schema: {
      tags: ['Orders'],
      security: bearer,
      params: S.identity,
      summary: 'Get current order snapshot',
      response: { 200: S.snapshot },
    },
  },
  async (req) => snapshot(viewable(idOf(req), req.user)),
)
app.get(
  '/api/orders/:id/track',
  {
    ...secure,
    schema: {
      tags: ['Orders'],
      security: bearer,
      params: S.identity,
      summary: 'Subscribe to SSE snapshots using a bearer header',
      response: {
        200: {
          description: 'A JSON order snapshot per data frame. Reconnect for latest state.',
          content: { 'text/event-stream': { schema: { type: 'string' } } },
        },
      },
    },
  },
  async (req, reply) => {
    check(
      req.user.role === 'customer' || req.user.role === 'admin',
      403,
      'FORBIDDEN',
      'Customer or admin required.',
    )
    const o = viewable(idOf(req), req.user)
    reply.hijack()
    streamOrder(o.id, reply.raw, req.user.exp)
  },
)

app.post(
  '/api/riders/:id/location',
  {
    ...secure,
    schema: {
      tags: ['Riders'],
      security: bearer,
      params: S.identity,
      body: S.point,
      summary: 'Update position every five seconds',
      response: { 200: T.Object({ online: T.Boolean(), seen_at: T.Number() }) },
    },
  },
  async (req) => {
    const rider = riderSelf(req)
    const { lat, lng } = req.body as Point
    const now = Date.now()
    run(
      `INSERT INTO locations(rider_id,lat,lng,seen) VALUES(?,?,?,?)
    ON CONFLICT(rider_id) DO UPDATE SET lat=excluded.lat,lng=excluded.lng,seen=excluded.seen`,
      rider,
      lat,
      lng,
      now,
    )
    moved(rider)
    return { online: true, seen_at: now }
  },
)
app.get(
  '/api/riders/:id/offers',
  {
    ...secure,
    schema: {
      tags: ['Riders'],
      security: bearer,
      params: S.identity,
      summary: 'List open, unexpired offers',
      response: { 200: S.offers },
    },
  },
  async (req) => ({ offers: available(riderSelf(req)) }),
)
app.post(
  '/api/riders/:id/offers/:offerId/accept',
  {
    ...secure,
    schema: {
      tags: ['Riders'],
      security: bearer,
      params: T.Object({ id: S.id, offerId: S.id }),
      summary: 'Claim a reserved slot within 30 seconds',
      response: { 200: S.snapshot },
    },
  },
  async (req) => {
    const id = accept(riderSelf(req), (req.params as { offerId: string }).offerId)
    publish(id)
    return snapshot(order(id))
  },
)
app.get(
  '/api/riders/:id/route',
  {
    ...secure,
    schema: {
      tags: ['Riders'],
      security: bearer,
      params: S.identity,
      summary: 'Optimized stops for compatible two-order batches',
    },
  },
  async (req) => route(riderSelf(req)),
)
app.post(
  '/api/support/ask',
  {
    ...secure,
    schema: {
      tags: ['Support'],
      security: bearer,
      body: S.ask,
      summary: 'Ask about delivery or delays with a grounded tool trace',
      response: { 200: S.answer },
    },
  },
  async (req) => {
    check(
      req.user.role === 'customer' || req.user.role === 'admin',
      403,
      'FORBIDDEN',
      'Customer or admin required.',
    )
    const { order_id, question } = req.body as Static<typeof S.ask>
    return ask(req.user, order_id, question)
  },
)
app.get(
  '/api/admin/delays',
  {
    ...secure,
    schema: {
      tags: ['Operations'],
      security: bearer,
      summary: 'Admin • 200 oldest active stages and reason codes',
    },
  },
  async (req) => {
    role(req, 'admin')
    return operations()
  },
)
app.get(
  '/api/admin/orders/:id/events',
  {
    ...secure,
    schema: {
      tags: ['Operations'],
      security: bearer,
      params: S.identity,
      summary: 'Admin • committed order timeline',
    },
  },
  async (req) => {
    role(req, 'admin')
    order(idOf(req))
    return {
      events: all('SELECT seq,kind,at,detail FROM events WHERE order_id=? ORDER BY seq', idOf(req)),
    }
  },
)

const workerFile = import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js'
const worker = new Worker(new URL(workerFile, import.meta.url))
let stopping = false
worker.on('message', (message) => {
  if (message.order) publish(message.order)
})
worker.on('error', (error) => app.log.error(error))
worker.on('exit', () => {
  if (!stopping) process.exit(1)
})
await once(worker, 'message')
const url = await app.listen({ host: config.host, port: config.port })
console.log('Tomato Live running at ' + url)

async function shutdown() {
  stopping = true
  const deadline = setTimeout(() => process.exit(0), 5000)
  deadline.unref()
  await app.close()
  await worker.terminate()
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
