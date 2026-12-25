import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { config } from './config.ts'

// On a volume-backed Linux deployment, never silently create an empty database
// on the container filesystem if the volume is accidentally detached.
if (process.env.REQUIRE_DB_MOUNT === 'true') {
  const dir = dirname(config.path)
  const mounted =
    process.platform === 'linux' &&
    readFileSync('/proc/self/mountinfo', 'utf8')
      .split('\n')
      .some((line) => line.split(' ')[4] === dir)
  if (!mounted) throw Error('Refusing to start without a separate mount at ' + dir)
}

mkdirSync(dirname(config.path), { recursive: true })
const db = new DatabaseSync(config.path)
db.exec(
  'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;',
)

export function migrate() {
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'))
}

// One connection per thread. SQL strings are static, all user data uses bind parameters.
const statements = new Map<string, StatementSync>()
function sql(query: string) {
  if (!statements.has(query)) statements.set(query, db.prepare(query))
  return statements.get(query)!
}
export function one<T>(query: string, ...args: SQLInputValue[]) {
  return sql(query).get(...args) as T | undefined
}
export function all<T>(query: string, ...args: SQLInputValue[]) {
  return sql(query).all(...args) as T[]
}
export function run(query: string, ...args: SQLInputValue[]) {
  return sql(query).run(...args).changes
}

// Get the write lock BEFORE reading state. No awaits or network IO in transactions.
export function atomic<T>(work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
