# Tomato Live

[Live demo](https://tomato-live-vedant.de.deplexo.com/) · [API docs](https://tomato-live-vedant.de.deplexo.com/docs) · [OpenAPI JSON](https://tomato-live-vedant.de.deplexo.com/docs/json) · [Health check](https://tomato-live-vedant.de.deplexo.com/health)

The primary demo runs on Deplexo with a private SQLite volume. Use synthetic test data only.

A paid food order moves from a restaurant to one rider and one customer. The HTTP server records **READY** and commits a durable dispatch job. A separate worker offers the order to the closest available rider. The customer follows the trip over SSE.

**Try it** · Open `/` and press **Run demo**. The illustrated Bengaluru route sends real HTTP requests and location updates to an isolated fleet. Pause and use **Next step** to examine a transition, then use **Ask AI support** to inspect the evidence behind an answer. The API activity panel shows responses and stream updates.

[Architecture and failure cases](ARCHITECTURE.md) · [Integration tests](test/api.test.ts) · [Simulator](scripts/simulate.ts)

## Run locally

Use Node.js 24.14 or newer in the 24.x line, with the bundled SQLite module and R*Tree enabled. No build step, external model key, Redis or database daemon is needed.

```sh
npm ci
cp .env.example .env
npm start
```

In PowerShell use `Copy-Item .env.example .env`. The demo is at [localhost:3000](http://127.0.0.1:3000/), Swagger UI at [/docs](http://127.0.0.1:3000/docs), OpenAPI JSON at [/docs/json](http://127.0.0.1:3000/docs/json) and readiness at [/health](http://127.0.0.1:3000/health).

## Exercise the contract

Send JSON and `Authorization: Bearer <token>` unless the endpoint is public. Request errors have the shape `{"error":{"code":"PAYMENT_REQUIRED","message":"Payment must succeed before acceptance."}}`. IDs are strings. Times are Unix milliseconds unless stated otherwise. Prices are positive integer rupees for this mock.

1. **Seed** via public `POST /api/eval/actors` with `{"riders":2,"restaurants":1,"customers":1,"near":{"lat":12.9716,"lng":77.5946},"rider_capacity":2}`. The response contains `riders`, `restaurants` and `customers` arrays with `id` and `token` plus rider `capacity`. JWTs expire in 24 hours. Restaurants sit at `near`. Riders start offline. All evaluator calls share the evaluation fleet.
2. **Go online** as each rider via `POST /api/riders/:id/location` with `{"lat":12.972,"lng":77.595}`. Ping every five seconds. Sixty seconds without a ping excludes a rider from dispatch.
3. **Place** as the customer via `POST /api/orders` with the header `Idempotency-Key: lunch-001`. Send `{"restaurant_id":"<restaurant id>","total":349,"delivery_location":{"lat":12.985,"lng":77.601}}`. The response includes `id`, `status`, `paid` and `total`. An optional `items` array contains `{name,quantity,price}` objects. A missing total is computed from items. A missing destination defaults to the customer seed point. Retry the same key and basket for the original order. Changing the basket returns 409.
4. **Pay** via public `POST /api/payments/webhook` with a unique event `{"id":"evt_001","type":"payment.succeeded","data":{"order_id":"<order id>","amount":349}}`. Sign the exact UTF-8 bytes. No pretty-printing or newline changes after signing. Example in Node.js below. The server rejects timestamps outside ±300 seconds, invalid signatures, mismatched amounts and duplicate events. Success sets `paid=true` while the order remains `PLACED`.
5. **Prepare** as the restaurant via `POST /api/orders/:id/status` with `{"status":"ACCEPTED"}` and then `{"status":"READY"}`. The dispatcher runs separately.
6. **Accept** as the rider. `GET /api/riders/:id/offers` returns `{"offers":[{"offer_id":"…","order_id":"…","distance_m":50,"expires_at":0}]}` with the actual expiry. `POST /api/riders/:id/offers/:offerId/accept` takes an empty body. Accept within 30 seconds. The customer can see the rider while the status is still `READY`. `GET /api/riders/:id/route` gives ordered pickup and drop-off stops.
7. **Deliver** with the assigned rider token using the same status endpoint for `PICKED_UP` then `DELIVERED`. Customers may request `CANCELLED` from `PLACED` or `ACCEPTED`. The restaurant and admin may also cancel at `READY`. There are no transitions out of a terminal state.

```js
import { createHmac, randomUUID } from 'node:crypto'
const raw = JSON.stringify({id: randomUUID(), type: 'payment.succeeded',
  data: {order_id: order.id, amount: order.total}})
const t = Math.floor(Date.now()/1000)
const mac = createHmac('sha256', process.env.WEBHOOK_SECRET)
  .update(t + '.' + raw).digest('hex')
await fetch(base + '/api/payments/webhook', {
  method: 'POST', body: raw,
  headers: {'Content-Type':'application/json', 'X-Signature':'t='+t+',v1='+mac}
})
```

## Track, ask and investigate

`GET /api/orders/:id` returns the current snapshot to the customer, restaurant, assigned rider or admin. Only the owning customer and admin can subscribe. Use a header-capable SSE client such as `fetch` or curl.

```sh
curl -N -H "Authorization: Bearer $CUSTOMER_TOKEN" "$BASE_URL/api/orders/$ORDER_ID/track"
```

Each `data:` frame is a full JSON snapshot including `status`, `rider_id`, `rider_location`, `rider_online`, `eta_seconds`, `eta_minutes` and `eta_stale`. Reconnect for the latest snapshot. The stream ends at token expiry, cancellation or delivery. Rider location is hidden after completion.

Ask `POST /api/support/ask` with `{"order_id":"<id>","question":"Why is it late?"}` or `"Where is my order?"`. A local intent classifier routes the question to read-only tools. Responses include the actual status, answer, delay code and tool trace. The evidence does not include traffic, weather or private rider details.

With the same private `JWT_SECRET` as the server, `npm run --silent admin` locally issues a 30-minute admin JWT. Never expose it in browser code. Admins can inspect `GET /api/admin/delays` and `GET /api/admin/orders/:id/events`.

## Verify

### Original Render benchmark · 25 December 2026

The included simulator ran against the public Render service in Singapore using the default 30-second offer and 60-second rider timeouts. This is a project-run measurement, independent of any official judging. Each rider polled once per second and pinged about every five seconds. The script spread orders over 100 seconds and simulated eight-second trips. Timing includes the client network and polling interval.

| Metric | Observed |
| --- | ---: |
| Delivered | 300 / 300 in 110.765 s |
| Moving riders | 100 |
| HTTP requests / location pings | 15,612 / 2,275 |
| Double assignments / capacity breaches | 0 / 0 |
| Peak load / configured capacity | 2 / 2 |
| READY request to acceptance response, p50 / p95 / max | 741 / 1,247 / 1,691 ms |

The client checks for duplicate winners, keeps each rider's outstanding orders in a map and re-reads every delivered order as its customer. A separate race test sends 20 concurrent claims against one offer.

### Reproduce

```sh
npm run check
npm test
npm run simulate -- --fast --orders 20 --riders 10
npm run simulate
npm run simulate -- --benchmark
```

Tests launch disposable API instances with real SQLite files and worker threads. The simulator expects an already running server and uses only HTTP. The default creates 200 orders with 100 moving riders. Benchmark mode spreads 300 orders over 100 seconds, polls for offers every second and requires all deliveries within 120 seconds. A duplicate, capacity breach, mismatched assignment or missed deadline fails the run. `--fast` compresses movement and order arrivals. Use `BASE_URL` for an authorized remote instance.

## Deployment

Run a **single instance** using `npm ci --omit=dev --ignore-scripts` and `node src/server.ts` or build the Dockerfile. Mount writable storage at `/app/data` in Docker. Configure a reverse proxy for unbuffered SSE. `/health` becomes available after the worker starts.

| Variable | Behavior |
| --- | --- |
| `NODE_ENV` | Use `production` on the host. Requires both secrets. |
| `JWT_SECRET` | Generate at least 32 random characters. Local fallback changes on restart. |
| `EVAL_ENABLED` | Set to `true` for competition hooks and the isolated demo. Off by default. |
| `WEBHOOK_SECRET` | Use `whsec_aiopen_r2_test` for the contest mock provider only. |
| `DB_PATH` | Defaults to `data/tomato.sqlite`. Use a persistent disk for restart durability. |
| `REQUIRE_DB_MOUNT` | Set to `true` for a Linux container with a dedicated mount at the parent directory of `DB_PATH`. Startup fails if the mount is missing. |
| `PORT` / `HOST` | Default 3000, loopback locally and all interfaces in production. |
| `PROXY_HOPS` | Number of trusted upstream proxies. Defaults to zero. |
| `ACCOUNT_RPM` | 1,800 requests per minute per authenticated actor. |
| `OFFER_TTL_MS` / `RIDER_TTL_MS` | 30000 / 60000. Shorter values are used in tests. |
| `RADIUS_METERS` | 5000. High demand can expand the search to 7500. |

Evaluation mode is a synthetic sandbox. Its public signing key and test identity factory make it unsuitable for real orders or payments. The Render free configuration can cold-start and **loses its database on sleep, restart or redeploy**. Seed fresh actors after a reset. A persistent volume and an always-on instance are required for durable hosting.

### Northflank deployment

Select Developer Sandbox and verify storage and compute fit the free quota before creating resources. Use one combined service with the repository Dockerfile, one replica and a public HTTP port on 3000. Configure an HTTP readiness probe at `/health`. Keep horizontal autoscaling and expiry disabled.

Attach a dedicated single read/write (ReadWriteOnce) NVMe volume at `/app/data`. Use `DB_PATH=/app/data/tomato.sqlite` and `REQUIRE_DB_MOUNT=true`. Inject a stable private `JWT_SECRET` via runtime environment variables, plus the evaluation settings above. All three SQLite files (database, WAL and shared memory) must stay on the same mount. The process uses UID and GID 1000.

Before relying on the service, place an order, settle it, wait for an offer and restart the container. Verify the same customer token still retrieves the paid order and a duplicate webhook returns 409. Repeating a previously used idempotency key must return the same order ID. [The restart test](test/restart.test.ts) covers local process recovery. Run the equivalent live check separately to verify the actual mount.

A volume does not replace a backup. Use the provider's scheduled snapshots when included in the account quota. For an application-consistent copy use SQLite's online backup API. Never copy just a busy database file while writes may still be in its WAL. A single attached writer can briefly interrupt requests during a restart.

### Deplexo free deployment

The included `deplexo.yaml` selects `Dockerfile.deplexo`. This contest-only image compiles TypeScript during the build and runs Node with a smaller heap. It serves the API and demo through HTTP port 3000. Evaluation mode and the public mock provider are enabled. Do not use this image for real customer information.

The image expects a private volume mounted at `/data`. It creates a random signing key on first boot if one was not supplied. The key is never included in the repository or served by the API. Keep the signing key and a consistent SQLite backup together, in secure storage. If the volume is missing or the existing database has lost its signing key, startup fails instead of silently resetting identities.

The [provider's volume](https://docs.deplexo.com/operations/storage/) persists across restarts and replacements on the same worker. Deleting the application deletes the volume. The free plan has finite memory, storage and transfer limits. Always check current quotas before running repeated simulations.
