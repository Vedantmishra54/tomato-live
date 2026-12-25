import { randomUUID } from 'node:crypto'
import { atomic, run } from './db.ts'
import type { FastifyInstance } from 'fastify'
import type { Static } from '@sinclair/typebox'
import type { seed } from './schemas.ts'

export function createActors(app: FastifyInstance, body: Static<typeof seed>, fleet = 'eval') {
  const { near, rider_capacity: capacity = 2 } = body
  return atomic(() => {
    function group(n: number, role: 'rider' | 'restaurant' | 'customer') {
      return Array.from({ length: n }, () => {
        const id = randomUUID()
        run(
          'INSERT INTO actors(id,role,fleet,capacity,lat,lng) VALUES(?,?,?,?,?,?)',
          id,
          role,
          fleet,
          capacity,
          near.lat,
          near.lng,
        )
        const token = app.jwt.sign({ sub: id, role }, { expiresIn: '24h' })
        return role === 'rider' ? { id, token, capacity } : { id, token }
      })
    }
    return {
      riders: group(body.riders, 'rider'),
      restaurants: group(body.restaurants, 'restaurant'),
      customers: group(body.customers, 'customer'),
    }
  })
}
