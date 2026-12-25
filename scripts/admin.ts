import Fastify from 'fastify'
import jwt from '@fastify/jwt'

const secret = process.env.JWT_SECRET
if (!secret || secret.length < 32)
  throw Error('Set JWT_SECRET to the same private secret as the server.')
const app = Fastify()
await app.register(jwt, { secret })
console.log(app.jwt.sign({ sub: 'ops', role: 'admin' }, { expiresIn: '30m' }))
await app.close()
