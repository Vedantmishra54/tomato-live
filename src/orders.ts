import { createHash, randomUUID } from 'node:crypto'
import { atomic, one, run } from './db.ts'
import { check, order, record, viewable, type Actor, type Point, type Status } from './model.ts'

type Line = { name: string; quantity: number; price: number }
export type Basket = { restaurant_id: string; total?: number; items?: Line[]; delivery_location?: Point }

export function place(user: Actor, key: string, input: Basket) {
  const items = (input.items ?? []).map(({ name, quantity, price }) => ({ name, quantity, price }))
  const sum = items.reduce((total, item) => total + item.price * item.quantity, 0)
  const total = input.total ?? sum
  check(
    total > 0 && total <= 100_000_000 && (!items.length || total === sum),
    400,
    'BAD_TOTAL',
    'Supply a positive total matching the line items.',
  )
  const restaurant = one<Point & { fleet: string }>(
    `SELECT lat,lng,fleet FROM actors WHERE id=? AND role='restaurant'`,
    input.restaurant_id,
  )
  const customer = one<Point & { fleet: string }>(
    'SELECT lat,lng,fleet FROM actors WHERE id=?',
    user.sub,
  )
  check(
    restaurant && customer && restaurant.fleet === customer.fleet,
    404,
    'BAD_RESTAURANT',
    'Unknown restaurant.',
  )
  const { lat, lng } = input.delivery_location ?? customer
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([input.restaurant_id, total, items, lat, lng]))
    .digest('hex')
  return atomic(() => {
    const found = one<{ id: string; fingerprint: string }>(
      'SELECT id,fingerprint FROM orders WHERE customer_id=? AND idem=?',
      user.sub,
      key,
    )
    if (found) {
      check(
        found.fingerprint === fingerprint,
        409,
        'KEY_REUSED',
        'Idempotency key was used for a different basket.',
      )
      return { id: found.id, created: false }
    }
    const id = randomUUID(),
      now = Date.now()
    run(
      `INSERT INTO orders(id,customer_id,restaurant_id,status,total,lat,lng,items,idem,fingerprint,created,changed)
        VALUES(?,?,?,'PLACED',?,?,?,?,?,?,?,?)`,
      id,
      user.sub,
      input.restaurant_id,
      total,
      lat,
      lng,
      JSON.stringify(items),
      key,
      fingerprint,
      now,
      now,
    )
    record(id, 'PLACED')
    return { id, created: true }
  })
}

const next: Partial<Record<Status, Status>> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'READY',
  READY: 'PICKED_UP',
  PICKED_UP: 'DELIVERED',
}

export function transition(id: string, target: Status, user: Actor) {
  return atomic(() => {
    const o = viewable(id, user)
    const admin = user.role === 'admin'
    if (target === 'CANCELLED') {
      const allowed = user.role === 'customer' || user.role === 'restaurant' || admin
      check(allowed, 403, 'FORBIDDEN', 'Only a customer, restaurant or admin can cancel.')
      check(
        ['PLACED', 'ACCEPTED'].includes(o.status) || (o.status === 'READY' && user.role !== 'customer'),
        409,
        'CANNOT_CANCEL',
        'It is too late to cancel this order.',
      )
    } else {
      const kitchenStep = target === 'ACCEPTED' || target === 'READY'
      check(
        admin || (kitchenStep ? user.role === 'restaurant' : user.role === 'rider'),
        403,
        'FORBIDDEN',
        'This role cannot make that change.',
      )
      check(
        next[o.status] === target,
        409,
        'ILLEGAL_TRANSITION',
        'Cannot move from ' + o.status + ' to ' + target + '.',
      )
      check(o.paid, 409, 'PAYMENT_REQUIRED', 'Payment must succeed before acceptance.')
      if (target === 'PICKED_UP') check(o.rider_id, 409, 'NO_RIDER', 'A rider must accept first.')
    }
    const now = Date.now()
    run('UPDATE orders SET status=?,changed=? WHERE id=?', target, now, id)
    if (target === 'READY') run('INSERT INTO jobs(order_id,due) VALUES(?,?)', id, now)
    if (target === 'CANCELLED' || target === 'DELIVERED') {
      run('DELETE FROM jobs WHERE order_id=?', id)
      run("UPDATE offers SET state='CLOSED' WHERE order_id=? AND state IN ('ACCEPTED','OPEN')", id)
    }
    record(id, target, user.role)
    return order(id)
  })
}
