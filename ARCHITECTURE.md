# How one delivery works

```mermaid
flowchart LR
  C[Customer] --> API[Fastify API]
  K[Restaurant] --> API
  R[Rider] --> API
  P[Mock payment provider] --> API
  API --> DB[(SQLite WAL)]
  DB --> Q[Due jobs]
  Q --> W[Dispatch worker thread]
  W --> DB
  W -->|committed offer| API
  API -->|SSE snapshots| C
```

The server uses Node 24 and TypeScript. A separate thread owns the dispatch loop. Each thread has a SQLite connection to one local file. The API commits state before sending an event. The worker reads the queue even when there is no HTTP traffic.

## Where correctness lives

| Invariant | Mechanism |
| --- | --- |
| One order per customer retry | Unique customer and idempotency key plus a hash of normalized input. |
| Only paid orders progress | Raw-byte HMAC, time window, unique payment event and order IDs, expected amount, state guard and SQL check. |
| No lost dispatch signal | The READY update, event and due job commit together. One job per order. |
| One active offer per order | Partial unique index covers OPEN and ACCEPTED. The conditional assignment update requires an unassigned READY order. |
| A rider cannot be overbooked | OPEN and ACCEPTED both consume capacity. The insert trigger rejects the first excess slot. Accepting converts an existing slot. |
| Expired offers cannot win | The API checks the server clock after acquiring the write lock. The worker timer is independent. |
| Only the assigned rider can deliver | JWT role and object ownership checks precede state changes. Admin overrides must still follow the graph. |

### Why two simultaneous accepts cannot both succeed

`BEGIN IMMEDIATE` acquires SQLite's single-writer lock before inspecting the offer. The first transaction checks owner, expiry, freshness, status and assignment. It sets the order's rider only when `rider_id IS NULL`, converts the reservation, deletes the job and appends an event. The second writer observes the closed opportunity and gets 409. An unrelated rider cannot see the offer. No transaction waits on network I/O.

Cancellation and delivery close active offers and remove jobs in the same transaction. Retaining the assigned ID makes completed delivery verifiable. The location is no longer disclosed.

### What if a rider taps Accept at 30.001 seconds?

The stored deadline wins even if the worker is late. At or after the deadline, acceptance fails. The worker independently marks the prior offer EXPIRED and searches again, prioritizing previously untried riders by distance. After all candidates have been tried, it rotates least recently offered first. If no one is available it backs off from 200 ms to 1.5 seconds. A committed job survives restart on persistent storage.

The worker scans up to 32 due rows every 75 ms and drains a full page immediately. It rechecks the due time under lock. A process failure before commit rolls back both the offer and timer. A failure after commit leaves an offer discoverable via polling. Worker failure exits the host process so a supervisor can restart it.

## Location cost and routing

One upsert per rider refreshes server time. Database triggers create or move an R*Tree point atomically. Stationary pings skip rewriting the tree. Storage scales with rider count instead of ping count. At a five-second cadence, 100 active riders generate roughly 20 writes per second. A rider becomes ineligible at 60 seconds even without a cleanup timer.

The worker performs a bounding-box query, discards stale or full riders, then computes Haversine distance to reject corners and rank candidates. Normal reach is 5 km. With at least three unassigned READY orders at the restaurant and fewer free local slots than that backlog, reach can grow by 50%. Each ride still consumes a slot. Two orders at the same stage from the same kitchen with drop-offs within 2 km can share a pickup. The nearer drop goes first. This greedy route is a recommendation, not a road-network solver.

## Live data and support

Subscriptions are indexed by order in one process. A ping refreshes only the rider's active orders when streams exist. SSE pushes on payment, transitions, offers, assignment and movement. A 10-second snapshot refresh handles silent riders. Slow consumers are disconnected on backpressure and can request current state. The stream is a snapshot feed with no historical replay guarantee.

ETA combines remaining preparation time, a dispatch allowance, intermediate stops, distance × 1.25 at 20 km/h and handoff time. These are explicit estimates. Stale data is flagged. Delivered and cancelled orders have zero remaining time.

The small in-process classifier in `src/support.ts` compares a question's normalized character trigrams with two labeled centroids. The tool dispatcher calls `get_order` with ownership enforcement, `get_tracking` and `classify_delay`, plus `get_stage_history` for delay questions. The final sentences are generated from verified fields and reason templates. User text cannot supply status, query arbitrary orders or trigger mutations. Classification errors may affect detail, never the saved order state. Ops uses the same reason codes.

## Boundaries and next steps

The active SQLite file and its WAL must stay on local durable storage. Free ephemeral hosting discards both on reset. A single writer and in-memory SSE connections are intentional for one instance. Machine failure, multiple API replicas and durable cross-region fanout require additional work. A next version would move transactions and geographic queries to PostgreSQL/PostGIS, claim jobs with row locks, publish committed events through an outbox and use a shared limiter and fanout bus.

Customer-supplied prices and public test webhooks are for simulation. A commercial deployment needs server-side menu pricing, account provisioning, refunds, automatic recovery for offline assigned riders, and retention rules. No refund or alternate delivery is claimed automatically.
