import type { StoredAnswer } from './chats'
import type { Citation } from './citations'
import type { Suggestion } from './file-editor'
import type { ReviewEvidence, StoredReview } from './reviews'
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, vector } from 'drizzle-orm/pg-core'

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
    /** Not used any more. It stays, so that the version tagged with-knowledge-graph still runs on this database. */
    totalEntities: integer('total_entities').notNull().default(0),
    status: text({ enum: ['processing', 'indexed', 'failed'] }).notNull().default('processing'),
    errorMessage: text('error_message'),
    /** Whether the table `experiments` holds what this paper tested. */
    experimentsStatus: text('experiments_status', { enum: ['waiting', 'read', 'failed'] }).notNull().default('waiting'),
    experimentsError: text('experiments_error'),
    /** When the user marked the paper as read. */
    readAt: timestamp('read_at', { withTimezone: true }),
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

// What each paper tested, one row for each method and dataset. A model reads it, and code checks the quote and the names.
export const experiments = pgTable(
  'experiments',
  {
    id: id(),
    paperId: integer('paper_id').notNull().references(() => papers.id, { onDelete: 'cascade' }),
    /** The position of the passage that says it. */
    position: integer().notNull(),
    page: integer().notNull(),
    method: text().notNull(),
    dataset: text().notNull(),
    baselines: jsonb().$type<string[]>().notNull(),
    metrics: jsonb().$type<{ name: string; value: string | null }[]>().notNull(),
    quote: text().notNull(),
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
    /** Finds this answer when the same question is asked again. Null if it may not be used again. */
    memoryKey: text('memory_key'),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.chatId), index().on(t.memoryKey)],
)

// What the user keeps of a project. The sources are kept as they were shown, so a file still reads the same after a paper is deleted.
export const projectFiles = pgTable(
  'files',
  {
    id: id(),
    uid: text().notNull().unique(),
    libraryId: integer('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    kind: text({ enum: ['compare', 'gaps', 'review', 'proposal'] }).notNull(),
    title: text().notNull(),
    content: text().notNull(),
    sources: jsonb().$type<Citation[]>().notNull(),
    /** The blocks of the text that passed the checks of the app. Any other block was written by hand. */
    checked: jsonb().$type<string[]>().notNull(),
    /** Only for a review: the findings behind the text. */
    review: jsonb().$type<ReviewEvidence>(),
    /** An edit by the AI that waits for the user. */
    suggestion: jsonb().$type<Suggestion>(),
    /** Grows with every change, so an older window cannot overwrite a newer text. */
    version: integer().notNull().default(1),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.libraryId)],
)

// Reviews from before there were files. The API moves them when it starts.
export const reviews = pgTable(
  'reviews',
  {
    id: id(),
    uid: text().notNull().unique(),
    libraryId: integer('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    topic: text().notNull(),
    content: jsonb().$type<StoredReview>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.libraryId)],
)

// The long memory: what the user concluded, in their own words. It is never evidence for what a paper says.
export const notes = pgTable(
  'notes',
  {
    id: id(),
    uid: text().notNull().unique(),
    libraryId: integer('library_id').notNull().references(() => libraries.id, { onDelete: 'cascade' }),
    text: text().notNull(),
    /** The question the user was reading about, if the note was written under an answer. */
    question: text(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.libraryId)],
)

export const notePapers = pgTable(
  'note_papers',
  {
    noteId: integer('note_id').notNull().references(() => notes.id, { onDelete: 'cascade' }),
    paperId: integer('paper_id').notNull().references(() => papers.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.noteId, t.paperId] }), index().on(t.paperId)],
)

/** The providers that the user set in the app. Without a row, `.env` counts. */
export const settings = pgTable('settings', {
  provider: text().$type<'general' | 'chat'>().primaryKey(),
  url: text().notNull(),
  /** As readable here as it is in `.env`. The API never sends it back. */
  key: text().notNull(),
  model: text().notNull(),
})
