import type { StoredAnswer } from './chats'
import { index, integer, jsonb, pgTable, text, timestamp, vector } from 'drizzle-orm/pg-core'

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

// Qdrant searches the vectors. The copy here lets it be rebuilt without paying for embeddings again.
export const chunks = pgTable(
  'chunks',
  {
    id: id(),
    paperId: integer('paper_id').notNull().references(() => papers.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
    page: integer().notNull(),
    section: text(),
    text: text().notNull(),
    embedding: vector({ dimensions: 768 }).notNull(),
  },
  (t) => [index().on(t.paperId)],
)

export const chats = pgTable(
  'chats',
  {
    id: id(),
    uid: text().notNull().unique(),
    libraryId: integer('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.libraryId)],
)

// The answer is kept as it was shown, with its sources, so it still reads the same after a paper is deleted or indexed again.
export const chatTurns = pgTable(
  'chat_turns',
  {
    id: id(),
    chatId: integer('chat_id').notNull().references(() => chats.id, { onDelete: 'cascade' }),
    question: text().notNull(),
    answer: jsonb().$type<StoredAnswer>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.chatId)],
)
