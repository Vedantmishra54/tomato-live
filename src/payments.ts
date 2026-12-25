import { createHmac, timingSafeEqual } from 'node:crypto'
import { atomic, one, run } from './db.ts'
import { config } from './config.ts'
import { check, order, record } from './model.ts'

export type Payment = {
  id: string
  type: 'payment.succeeded'
  data: { order_id: string; amount: number }
}
export function signature(raw: Buffer, t: string) {
  return createHmac('sha256', config.webhook)
    .update(t + '.')
    .update(raw)
    .digest()
}
export function settle(event: Payment, raw: Buffer, header: string | undefined) {
  const parts = /^t=(\d{1,12}),\s*v1=([a-fA-F0-9]{64})$/.exec(header ?? '')
  check(
    parts &&
      Math.abs(Math.floor(Date.now() / 1000) - Number(parts[1])) <= 300 &&
      timingSafeEqual(signature(raw, parts[1]), Buffer.from(parts[2], 'hex')),
    401,
    'BAD_SIGNATURE',
    'Invalid or stale signature.',
  )
  const { order_id: id, amount } = event.data
  return atomic(() => {
    check(
      !one('SELECT 1 FROM payments WHERE event_id=?', event.id),
      409,
      'EVENT_REPLAY',
      'Payment event already processed.',
    )
    const o = order(id)
    check(!o.paid && o.status === 'PLACED', 409, 'NOT_PAYABLE', 'Order is no longer payable.')
    check(o.total === amount, 409, 'AMOUNT_MISMATCH', 'Payment amount does not match order total.')
    run('INSERT INTO payments VALUES(?,?,?,?)', event.id, id, amount, Date.now())
    run('UPDATE orders SET paid=1 WHERE id=?', id)
    record(id, 'PAID')
    return id
  })
}
