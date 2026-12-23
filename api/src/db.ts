import { fileURLToPath } from 'node:url'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'
import { env } from './env'
import { libraries } from './schema'

export const DEFAULT_LIBRARY = 'lib_default'

// postgres.js connects on the first query, so importing this file opens nothing.
const client = postgres(env.databaseUrl, { onnotice: () => {}, connect_timeout: 5 })
export const db = drizzle(client)

export async function prepareDatabase() {
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) })
  await db
    .insert(libraries)
    .values({ uid: DEFAULT_LIBRARY, name: 'General Library', description: 'Default library' })
    .onConflictDoNothing()
}

export const closeDatabase = () => client.end()
