// Used by the small competition image. The data mount is never exposed by HTTP.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

if (!process.env.JWT_SECRET) {
  const keyFile = join(dirname(process.env.DB_PATH), '.signing-key')
  if (!existsSync(keyFile)) {
    if (existsSync(process.env.DB_PATH)) throw Error('Restore the missing signing key with this database.')
    writeFileSync(keyFile, randomBytes(48).toString('hex'), { flag: 'wx', mode: 0o600 })
  }
  process.env.JWT_SECRET = readFileSync(keyFile, 'utf8').trim()
}
await import('./dist/server.js')
