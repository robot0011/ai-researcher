import { index, integer, pgTable, text, timestamp, vector } from 'drizzle-orm/pg-core'

const id = () => integer().primaryKey().generatedAlwaysAsIdentity()
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()

export const libraries = pgTable('libraries', {
  id: id(),
  uid: text().notNull().unique(),
  name: text().notNull(),
  description: text().notNull().default(''),
  createdAt: createdAt(),
})

export const papers = pgTable(
  'papers',
  {
    id: id(),
    uid: text().notNull().unique(),
    libraryId: integer('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    abstract: text().notNull().default(''),
    totalPages: integer('total_pages').notNull().default(0),
    totalEntities: integer('total_entities').notNull().default(0),
    status: text({ enum: ['processing', 'indexed', 'failed'] }).notNull().default('processing'),
    errorMessage: text('error_message'),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.libraryId)],
)

// No vector index: exact search is fast at this size and never misses a match.
export const chunks = pgTable(
  'chunks',
  {
    id: id(),
    paperId: integer('paper_id').notNull().references(() => papers.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
    page: integer().notNull(),
    text: text().notNull(),
    embedding: vector({ dimensions: 768 }).notNull(),
  },
  (t) => [index().on(t.paperId)],
)
