import neo4j, { type ManagedTransaction, type Node, type Path } from 'neo4j-driver'
import { env } from './env'
import { type Knowledge, type KnownEntity, RELATIONS, type RelationType, type Vocabulary, entityKey, searchKeys, toKey } from './ontology'

// (Paper)-[:HAS_SECTION]->(Section)-[:HAS_PASSAGE]->(Chunk)
// (Paper)-[:FINDS]->(Finding)-[:EVIDENCED_BY]->(Chunk)     (Finding)-[:REPORTS_METRIC]->(Metric)
// (Finding)-[:ABOUT|COMPARED_TO|TESTED_ON]->(Entity)       (Paper)-[:MENTIONS]->(Entity)
// (Entity)-[:IS_A|SOLVES|USES|EXTENDS|COMPARED_WITH|EVALUATED_ON {paper_uid, evidence}]->(Entity), see ontology.ts. `evidence` is the uid of a chunk, if known
// (Reader)-[:HAS_READ]->(Paper)   (Reader)-[:WROTE]->(Note)-[:FROM]->(Paper)   (Note)-[:ON]->(Entity)      What the user did, see memory.ts
// Entities are shared between papers. Everything else, and each relation between entities, belongs to one paper.

const RELATION_TYPES = Object.keys(RELATIONS) as RelationType[]

// The driver connects on the first query, so importing this file opens nothing.
const driver = neo4j.driver(env.neo4jUrl, neo4j.auth.basic(env.neo4jUser, env.neo4jPassword), {
  disableLosslessIntegers: true,
  connectionTimeout: 5_000,
  connectionAcquisitionTimeout: 10_000,
  maxTransactionRetryTime: 5_000,
})

export interface GraphData {
  nodes: { id: string; label: string; properties: Record<string, unknown> }[]
  edges: { source: string; target: string; type: string }[]
}

export async function prepareGraph() {
  for (const [label, property] of [['Paper', 'uid'], ['Finding', 'uid'], ['Chunk', 'uid'], ['Metric', 'uid'], ['Section', 'uid'], ['Entity', 'key'], ['Reader', 'uid'], ['Note', 'uid']]) {
    await driver.executeQuery(`CREATE CONSTRAINT IF NOT EXISTS FOR (n:${label}) REQUIRE n.${property} IS UNIQUE`)
  }
}

export const closeGraph = () => driver.close()

/** Counts papers whose graph was made before the semantic model. They have to be indexed again. */
export async function countOutdatedPapers(): Promise<number> {
  const { records } = await driver.executeQuery('MATCH (p:Paper) WHERE EXISTS { (p)-->(:Concept|Dataset) } RETURN count(p) AS papers', {}, { routing: neo4j.routing.READ })
  return records[0]?.get('papers') ?? 0
}

export async function readKnownEntities(): Promise<KnownEntity[]> {
  const { records } = await driver.executeQuery(
    'MATCH (n:Entity) RETURN n.key AS key, n.names AS names, EXISTS { (n)<-[:IS_A]-() } AS family ORDER BY key', {}, { routing: neo4j.routing.READ })
  return records.map((r) => ({ key: r.get('key'), names: r.get('names'), family: r.get('family') }))
}

/** The families and tasks that these papers already use. */
export async function readVocabulary(paperUids: string[]): Promise<Vocabulary> {
  const { records } = await driver.executeQuery(
    `MATCH (:Entity)-[r:IS_A|SOLVES]->(n:Entity) WHERE r.paper_uid IN $papers
     RETURN DISTINCT type(r) AS type, n.name AS name ORDER BY name`, { papers: paperUids }, { routing: neo4j.routing.READ })
  const names = (type: RelationType) => records.filter((r) => r.get('type') === type).map((r) => r.get('name') as string)
  return { families: names('IS_A'), tasks: names('SOLVES') }
}

/** `merges` joins entities of the graph that turned out to be one. */
export async function savePaperGraph(paper: { uid: string; title: string }, graph: Knowledge, merges: { from: string; to: string }[] = []) {
  const findings = graph.findings.map((f, i) => ({ ...f, uid: `${paper.uid}_f${i}` }))
  const sections = [...new Set(findings.flatMap((f) => f.evidence.section ?? []))]
  const params = {
    paper,
    entities: graph.entities.map((e) => ({ ...e, aliases: searchKeys(e) })),
    findings: findings.map(({ uid, kind, claim, evidence }) => ({ uid, kind, claim, evidence: { uid: evidence.uid, page: evidence.page, text: evidence.text } })),
    sections: sections.map((title, i) => ({
      uid: `${paper.uid}_s${i}`, title, chunks: findings.filter((f) => f.evidence.section === title).map((f) => f.evidence.uid),
    })),
    about: findings.flatMap((f) => (f.subject ? [{ finding: f.uid, key: f.subject }] : [])),
    compared: findings.flatMap((f) => f.comparedWith.map((key) => ({ finding: f.uid, key }))),
    tested: findings.flatMap((f) => f.datasets.map((key) => ({ finding: f.uid, key }))),
    metrics: findings.flatMap((f) => f.metrics.map((m, i) => ({ finding: f.uid, uid: `${f.uid}_m${i}`, key: toKey(m.name), ...m }))),
  }
  const session = driver.session()
  try {
    await session.executeWrite(async (tx) => {
      for (const merge of merges) await joinEntities(tx, merge)
      await tx.run('MERGE (p:Paper {uid: $paper.uid}) SET p.title = $paper.title', params)
      await tx.run(
        `MATCH (p:Paper {uid: $paper.uid}) UNWIND $entities AS e
         MERGE (n:Entity {key: e.key}) ON CREATE SET n.name = e.name, n.kind = e.kind, n.names = [], n.aliases = []
         SET n.names = n.names + [x IN e.names WHERE NOT x IN n.names], n.aliases = n.aliases + [x IN e.aliases WHERE NOT x IN n.aliases],
             n.kind = CASE WHEN e.kind = 'dataset' THEN e.kind ELSE n.kind END
         MERGE (p)-[r:MENTIONS]->(n) SET r.description = e.description`, params)
      await tx.run(
        `MATCH (p:Paper {uid: $paper.uid}) UNWIND $findings AS f
         MERGE (e:Chunk {uid: f.evidence.uid}) ON CREATE SET e.paper_uid = p.uid, e.page = f.evidence.page, e.text = f.evidence.text
         CREATE (p)-[:FINDS]->(:Finding {uid: f.uid, paper_uid: p.uid, kind: f.kind, claim: f.claim})-[:EVIDENCED_BY]->(e)`, params)
      await tx.run(
        `MATCH (p:Paper {uid: $paper.uid}) UNWIND $sections AS s
         CREATE (p)-[:HAS_SECTION]->(n:Section {uid: s.uid, paper_uid: p.uid, title: s.title})
         WITH n, s UNWIND s.chunks AS uid MATCH (e:Chunk {uid: uid}) MERGE (n)-[:HAS_PASSAGE]->(e)`, params)
      for (const [type, links] of [['ABOUT', params.about], ['COMPARED_TO', params.compared], ['TESTED_ON', params.tested]] as const) {
        await tx.run(`UNWIND $links AS l MATCH (f:Finding {uid: l.finding}), (n:Entity {key: l.key}) MERGE (f)-[:${type}]->(n)`, { links })
      }
      await tx.run(
        `UNWIND $metrics AS m MATCH (f:Finding {uid: m.finding})
         CREATE (f)-[:REPORTS_METRIC]->(:Metric {uid: m.uid, paper_uid: $paper.uid, key: m.key, name: m.name, value: m.value})`, params)
      for (const type of RELATION_TYPES) {
        await tx.run(
          `UNWIND $relations AS r MATCH (a:Entity {key: r.source}), (b:Entity {key: r.target}) MERGE (a)-[l:${type} {paper_uid: $paper.uid}]->(b) SET l.evidence = r.evidence`,
          { paper, relations: graph.relations.filter((r) => r.type === type).map((r) => ({ ...r, evidence: r.evidence ?? null })) })
      }
    })
  } finally {
    await session.close()
  }
}

async function joinEntities(tx: ManagedTransaction, merge: { from: string; to: string }) {
  const pair = 'MATCH (old:Entity {key: $from}), (kept:Entity {key: $to})'
  for (const type of ['MENTIONS', 'ABOUT', 'COMPARED_TO', 'TESTED_ON']) {
    await tx.run(`${pair} MATCH (x)-[r:${type}]->(old) MERGE (x)-[new:${type}]->(kept) ON CREATE SET new = properties(r)`, merge)
  }
  for (const type of RELATION_TYPES) {
    await tx.run(`${pair} MATCH (old)-[r:${type}]->(x) WHERE x <> kept MERGE (kept)-[l:${type} {paper_uid: r.paper_uid}]->(x) SET l.evidence = coalesce(l.evidence, r.evidence)`, merge)
    await tx.run(`${pair} MATCH (x)-[r:${type}]->(old) WHERE x <> kept MERGE (x)-[l:${type} {paper_uid: r.paper_uid}]->(kept) SET l.evidence = coalesce(l.evidence, r.evidence)`, merge)
  }
  await tx.run(
    `${pair} SET kept.names = kept.names + [x IN old.names WHERE NOT x IN kept.names], kept.aliases = kept.aliases + [x IN old.aliases WHERE NOT x IN kept.aliases]
     DETACH DELETE old`, merge)
}

export async function deletePaperGraph(paperUids: string[]) {
  const session = driver.session()
  try {
    await session.executeWrite(async (tx) => {
      await tx.run('MATCH (n:Paper|Finding|Chunk|Metric|Section) WHERE n.uid IN $uids OR n.paper_uid IN $uids DETACH DELETE n', { uids: paperUids })
      // Concept and Dataset are from before the semantic model.
      await tx.run('MATCH (:Entity|Concept)-[r]->(:Entity|Concept) WHERE r.paper_uid IN $uids DELETE r', { uids: paperUids })
      await tx.run('MATCH (n:Entity|Concept|Dataset) WHERE NOT (n)<--(:Paper) DETACH DELETE n')
    })
  } finally {
    await session.close()
  }
}

const nodeId = (node: Node) => {
  const label = node.labels[0]
  if (label === 'Entity' || label === 'Concept' || label === 'Dataset') return `${label.toLowerCase()}:${node.properties.key}`
  return String(node.properties.uid)
}

function toGraphData(paths: Path[]): GraphData {
  const nodes = new Map<string, GraphData['nodes'][number]>()
  const edges = new Map<string, GraphData['edges'][number]>()
  const add = (node: Node) => {
    const id = nodeId(node)
    const label = node.labels[0] === 'Chunk' ? 'Evidence' : (node.labels[0] ?? '')
    // Other spellings may come from another library.
    const { names, aliases, ...properties } = node.properties
    if (!nodes.has(id)) nodes.set(id, { id, label, properties })
    return id
  }
  for (const path of paths) {
    add(path.start)
    for (const { start, relationship, end } of path.segments) {
      // A path can walk a relationship backwards, so read the direction from the relationship.
      const forward = relationship.startNodeElementId === start.elementId
      const [source, target] = forward ? [add(start), add(end)] : [add(end), add(start)]
      edges.set(`${source} ${relationship.type} ${target}`, { source, target, type: relationship.type })
      const entity = nodes.get(target)
      if (relationship.type === 'MENTIONS' && entity && relationship.properties.description) entity.properties.description ??= relationship.properties.description
    }
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] }
}

export async function readPaperGraph(paperUids: string[]): Promise<GraphData> {
  const { records } = await driver.executeQuery(
    `MATCH path = (p:Paper) WHERE p.uid IN $uids RETURN path
     UNION ALL MATCH path = (p:Paper)-->() WHERE p.uid IN $uids RETURN path
     UNION ALL MATCH path = (s:Section)-->() WHERE s.paper_uid IN $uids RETURN path
     UNION ALL MATCH path = (f:Finding)-->() WHERE f.paper_uid IN $uids RETURN path
     UNION ALL MATCH path = (:Entity)-[r]->(:Entity) WHERE r.paper_uid IN $uids RETURN path`,
    { uids: paperUids },
    { routing: neo4j.routing.READ },
  )
  return toGraphData(records.map((r) => r.get('path')))
}

// The part of the graph behind an answer: the findings its sources support, and what those are about.
export async function readEvidenceGraph(chunkUids: string[]): Promise<GraphData> {
  if (!env.useGraph) return { nodes: [], edges: [] }
  const { records } = await driver.executeQuery(
    `MATCH path = (p:Paper)-[:FINDS]->(f:Finding)-->() WHERE EXISTS { (f)-[:EVIDENCED_BY]->(e:Chunk) WHERE e.uid IN $uids } RETURN path
     UNION ALL MATCH path = (p:Paper)-[:MENTIONS]->(:Entity)<-[:ABOUT]-(f:Finding)<-[:FINDS]-(p)
       WHERE EXISTS { (f)-[:EVIDENCED_BY]->(e:Chunk) WHERE e.uid IN $uids } RETURN path`,
    { uids: chunkUids },
    { routing: neo4j.routing.READ },
  )
  return toGraphData(records.map((r) => r.get('path')))
}

// Walks passage -> finding -> shared entity -> other finding -> its passage, or between two entities of one family.
// Sharing something rare counts more than sharing something most findings mention, and an entity more than a family.
export async function findRelatedChunks(chunkUids: string[], paperUids: string[], limit: number) {
  const { records } = await driver.executeQuery(
    `CALL {
       MATCH (e:Chunk)<-[:EVIDENCED_BY]-(:Finding)-[:ABOUT|COMPARED_TO|TESTED_ON]->(shared:Entity)<-[:ABOUT|COMPARED_TO|TESTED_ON]-(:Finding)-[:EVIDENCED_BY]->(other:Chunk)
       WHERE e.uid IN $uids AND NOT other.uid IN $uids AND other.paper_uid IN $papers
       WITH DISTINCT other, shared
       RETURN other, shared, 1.0 / COUNT { (shared)<-[:ABOUT|COMPARED_TO|TESTED_ON]-(:Finding) } AS weight
       UNION ALL
       MATCH (e:Chunk)<-[:EVIDENCED_BY]-(:Finding)-[:ABOUT]->(a:Entity)-[r1:IS_A]->(shared:Entity)<-[r2:IS_A]-(b:Entity)<-[:ABOUT]-(:Finding)-[:EVIDENCED_BY]->(other:Chunk)
       WHERE a <> b AND e.uid IN $uids AND NOT other.uid IN $uids AND other.paper_uid IN $papers AND r1.paper_uid IN $papers AND r2.paper_uid IN $papers
       WITH DISTINCT other, shared
       RETURN other, shared, 0.5 / COUNT { (shared)<-[:IS_A]-(:Entity)<-[:ABOUT]-(:Finding) } AS weight
     }
     RETURN other.uid AS uid, collect(DISTINCT shared.name) AS via, sum(weight) AS score
     ORDER BY score DESC, uid LIMIT toInteger($limit)`,
    { uids: chunkUids, papers: paperUids, limit },
    { routing: neo4j.routing.READ },
  )
  return records.map((r) => ({ uid: r.get('uid') as string, via: r.get('via') as string[] }))
}

export interface FactQuery {
  subject?: string | null
  compared_with?: string | null
  dataset?: string | null
  metric?: string | null
}

export interface Fact {
  uid: string
  claim: string
  chunkUid: string
  paperUid: string
  paper: string
  page: number
  subject: string | null
  comparedWith: string[]
  datasets: string[]
  metrics: string[]
}

/** Entities with this name, or else names that contain it, together with the members of a family of that name. */
async function matchEntities(name: string, paperUids: string[]): Promise<string[]> {
  const { records } = await driver.executeQuery(
    `MATCH (p:Paper)-[:MENTIONS]->(n:Entity) WHERE p.uid IN $papers AND any(a IN n.aliases WHERE a CONTAINS $key)
     WITH DISTINCT n, $key IN n.aliases AS exact
     OPTIONAL MATCH (n)<-[r:IS_A]-(member:Entity) WHERE r.paper_uid IN $papers
     RETURN n.key AS key, exact, collect(DISTINCT member.key) AS members`,
    { key: entityKey(name), papers: paperUids },
    { routing: neo4j.routing.READ },
  )
  const exact = records.filter((r) => r.get('exact'))
  return [...new Set((exact.length > 0 ? exact : records).flatMap((r) => [r.get('key') as string, ...(r.get('members') as string[])]))]
}

const MOST_FACTS = 200

/** Every paper gets a turn, so one long paper cannot hide what the others report. */
function takeTurns<T extends { paperUid: string }>(items: T[], limit: number): T[] {
  const turn = new Map<string, number>()
  const ranked = items.map((item) => {
    const place = turn.get(item.paperUid) ?? 0
    turn.set(item.paperUid, place + 1)
    return { item, place }
  })
  return ranked.sort((a, b) => a.place - b.place).slice(0, limit).map(({ item }) => item)
}

async function readFacts(where: string, params: Record<string, unknown>, limit: number): Promise<Fact[]> {
  const { records } = await driver.executeQuery(
    `MATCH (p:Paper)-[:FINDS]->(f:Finding)-[:EVIDENCED_BY]->(e:Chunk) WHERE p.uid IN $papers AND ${where}
     RETURN f.uid AS uid, f.claim AS claim, e.uid AS chunkUid, p.uid AS paperUid, p.title AS paper, e.page AS page,
       [(f)-[:ABOUT]->(n) | n.name][0] AS subject, [(f)-[:COMPARED_TO]->(n) | n.name] AS comparedWith,
       [(f)-[:TESTED_ON]->(n) | n.name] AS datasets, [(f)-[:REPORTS_METRIC]->(m) | m.name + ' = ' + m.value] AS metrics
     ORDER BY size(metrics) > 0 DESC, uid LIMIT ${MOST_FACTS}`,
    params,
    { routing: neo4j.routing.READ },
  )
  return takeTurns(records.map((r) => r.toObject() as Fact), limit)
}

const linksTo = (types: string, keys: string) => `EXISTS { (f)-[:${types}]->(n:Entity) WHERE n.key IN $${keys} }`

/** Facts that match every given name. `unknown` lists the names that no entity has. */
export async function queryFacts(query: FactQuery, paperUids: string[], limit: number): Promise<{ facts: Fact[]; unknown: string[] }> {
  const { metric, ...names } = query
  const keys: Record<string, string[]> = {}
  const unknown: string[] = []
  for (const [part, name] of Object.entries(names)) {
    if (!name) continue
    keys[part] = await matchEntities(name, paperUids)
    if (keys[part].length === 0) unknown.push(name)
  }
  if (unknown.length > 0) return { facts: [], unknown }
  const where = [
    keys.subject && keys.compared_with
      ? `(${linksTo('ABOUT', 'subject')} AND ${linksTo('COMPARED_TO', 'compared_with')} OR ${linksTo('ABOUT', 'compared_with')} AND ${linksTo('COMPARED_TO', 'subject')})`
      : keys.subject ? linksTo('ABOUT|COMPARED_TO', 'subject') : keys.compared_with && linksTo('COMPARED_TO|ABOUT', 'compared_with'),
    keys.dataset && linksTo('TESTED_ON', 'dataset'),
    metric && 'EXISTS { (f)-[:REPORTS_METRIC]->(m:Metric) WHERE m.key CONTAINS $metric }',
  ].filter(Boolean)
  if (where.length === 0) return { facts: [], unknown }
  return { facts: await readFacts(where.join(' AND '), { ...keys, metric: metric && toKey(metric), papers: paperUids }, limit), unknown }
}

/** Every finding that has something to do with a name. */
export async function findFindings(topic: string, paperUids: string[], limit: number): Promise<Fact[]> {
  const topics = await matchEntities(topic, paperUids)
  if (topics.length === 0) return []
  return readFacts(`(${linksTo('ABOUT|COMPARED_TO|TESTED_ON', 'topics')} OR EXISTS { (f)-[:ABOUT]->(:Entity)-[r:SOLVES]->(n:Entity) WHERE n.key IN $topics AND r.paper_uid IN $papers })`,
    { topics, papers: paperUids }, limit)
}

interface LinkEnd {
  key: string
  name: string
  aliases: string[]
}

export interface Link {
  source: LinkEnd
  type: RelationType
  target: LinkEnd
  paperUid: string
  paper: string
  evidence: string | null
}

/** What the papers connect to a name, in either direction. What a method uses and is tested on comes first, because families, tasks and comparisons are many. */
export async function findLinks(name: string, type: RelationType | null, paperUids: string[], limit: number): Promise<Link[]> {
  const { records } = await driver.executeQuery(
    `MATCH (a:Entity)-[r]->(b:Entity) WHERE r.paper_uid IN $papers AND (a.key IN $keys OR b.key IN $keys) AND ($type IS NULL OR type(r) = $type)
     MATCH (p:Paper {uid: r.paper_uid})
     RETURN a {.key, .name, .aliases} AS source, type(r) AS type, b {.key, .name, .aliases} AS target, p.uid AS paperUid, p.title AS paper, r.evidence AS evidence
     ORDER BY NOT type IN ['USES', 'EXTENDS', 'EVALUATED_ON'], type, source.key, target.key, paperUid`,
    { keys: await matchEntities(name, paperUids), papers: paperUids, type },
    { routing: neo4j.routing.READ },
  )
  return takeTurns(records.map((r) => r.toObject() as Link), limit)
}

export interface GraphMemory {
  read: string[]
  notes: { uid: string; text: string; papers: string[]; topics: string[] }[]
}

/** The names that these papers mention, with every spelling. */
export async function readTopics(paperUids: string[]): Promise<{ key: string; aliases: string[] }[]> {
  const { records } = await driver.executeQuery(
    'MATCH (p:Paper)-[:MENTIONS]->(n:Entity) WHERE p.uid IN $papers RETURN DISTINCT n.key AS key, n.aliases AS aliases', { papers: paperUids }, { routing: neo4j.routing.READ })
  return records.map((r) => r.toObject() as { key: string; aliases: string[] })
}

/** Puts this memory in place of what the graph held for the library. Null only removes it. */
export async function replaceMemoryGraph(libraryUid: string, memory: GraphMemory | null) {
  const session = driver.session()
  try {
    await session.executeWrite(async (tx) => {
      await tx.run('MATCH (r:Reader {uid: $library}) OPTIONAL MATCH (r)-[:WROTE]->(n:Note) DETACH DELETE n, r', { library: libraryUid })
      if (!memory || (memory.read.length === 0 && memory.notes.length === 0)) return
      const params = { library: libraryUid, ...memory }
      await tx.run('CREATE (:Reader {uid: $library})', params)
      await tx.run('MATCH (r:Reader {uid: $library}) UNWIND $read AS uid MATCH (p:Paper {uid: uid}) CREATE (r)-[:HAS_READ]->(p)', params)
      await tx.run('MATCH (r:Reader {uid: $library}) UNWIND $notes AS note CREATE (r)-[:WROTE]->(:Note {uid: note.uid, text: note.text})', params)
      await tx.run('UNWIND $notes AS note MATCH (n:Note {uid: note.uid}) UNWIND note.papers AS uid MATCH (p:Paper {uid: uid}) CREATE (n)-[:FROM]->(p)', params)
      await tx.run('UNWIND $notes AS note MATCH (n:Note {uid: note.uid}) UNWIND note.topics AS key MATCH (e:Entity {key: key}) CREATE (n)-[:ON]->(e)', params)
    })
  } finally {
    await session.close()
  }
}

export async function readNoteTopics(libraryUid: string): Promise<Map<string, { key: string; name: string }[]>> {
  const { records } = await driver.executeQuery(
    'MATCH (:Reader {uid: $library})-[:WROTE]->(n:Note)-[:ON]->(e:Entity) RETURN n.uid AS uid, e.key AS key, e.name AS name ORDER BY name',
    { library: libraryUid }, { routing: neo4j.routing.READ })
  const topics = new Map<string, { key: string; name: string }[]>()
  for (const r of records) topics.set(r.get('uid'), [...(topics.get(r.get('uid')) ?? []), { key: r.get('key'), name: r.get('name') }])
  return topics
}

const KNOWN_PAPERS = 'MATCH (r:Reader {uid: $library}) WITH r, [(r)-[:HAS_READ]->(p) | p.uid] + [(r)-[:WROTE]->()-[:FROM]->(p) | p.uid] AS known'

/** Papers that share names with what the user read or wrote about, but that they have not opened yet.
 * A name that few papers share counts more, and one from a note counts more than one from a paper that was read. */
export async function findNextPapers(libraryUid: string, paperUids: string[], limit: number): Promise<{ uid: string; title: string; via: string[]; keys: string[] }[]> {
  const { records } = await driver.executeQuery(
    `${KNOWN_PAPERS}
     CALL (r, known) {
       MATCH (p:Paper)-[:MENTIONS]->(topic:Entity) WHERE p.uid IN known RETURN DISTINCT topic, 1.0 AS weight
       UNION ALL
       MATCH (r)-[:WROTE]->()-[:ON]->(topic:Entity) RETURN DISTINCT topic, 3.0 AS weight
     }
     WITH known, topic, sum(weight) / COUNT { (topic)<-[:MENTIONS]-(p:Paper) WHERE p.uid IN $papers } AS weight
     MATCH (topic)<-[:MENTIONS]-(next:Paper) WHERE next.uid IN $papers AND NOT next.uid IN known
     WITH next, topic, weight ORDER BY weight DESC, topic.key
     RETURN next.uid AS uid, next.title AS title, collect(topic.name)[..3] AS via, collect(topic.key)[..3] AS keys, sum(weight) AS score
     ORDER BY score DESC, uid LIMIT toInteger($limit)`,
    { library: libraryUid, papers: paperUids, limit }, { routing: neo4j.routing.READ })
  return records.map((r) => ({ uid: r.get('uid'), title: r.get('title'), via: r.get('via'), keys: r.get('keys') }))
}

/** What the user read and wrote, and the names that lead from there to the next papers. */
export async function readMemoryGraph(libraryUid: string, next: { uid: string; keys: string[] }[]): Promise<GraphData> {
  const { records } = await driver.executeQuery(
    `MATCH path = (:Reader {uid: $library})-[:HAS_READ|WROTE]->() RETURN path
     UNION ALL MATCH path = (:Reader {uid: $library})-[:WROTE]->()-[:FROM|ON]->() RETURN path
     UNION ALL ${KNOWN_PAPERS} UNWIND $next AS n
       MATCH path = (p:Paper)-[:MENTIONS]->(e:Entity) WHERE e.key IN n.keys AND (p.uid = n.uid OR p.uid IN known) RETURN path`,
    { library: libraryUid, next }, { routing: neo4j.routing.READ })
  return toGraphData(records.map((r) => r.get('path')))
}

/** The names that most findings are about. */
export async function commonNames(paperUids: string[]): Promise<string[]> {
  const { records } = await driver.executeQuery(
    `MATCH (n:Entity)<-[:ABOUT|COMPARED_TO|TESTED_ON]-(f:Finding) WHERE f.paper_uid IN $papers
     RETURN n.name AS name, count(f) AS mentions ORDER BY mentions DESC, name LIMIT 25`,
    { papers: paperUids },
    { routing: neo4j.routing.READ },
  )
  return records.map((r) => r.get('name') as string)
}
