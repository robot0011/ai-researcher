import neo4j, { type Node, type Path } from 'neo4j-driver'
import { env } from './env'
import { type Extraction, toKey } from './extract'

// (Paper)-[:PROPOSES]->(Concept)       (Paper)-[:EVALUATES_ON]->(Dataset)
// (Paper)-[:FINDS]->(Finding)          (Finding)-[:EVIDENCED_BY]->(Chunk)
// (Finding)-[:ABOUT]->(Concept)        (Finding)-[:TESTED_ON]->(Dataset)
// (Finding)-[:REPORTS_METRIC]->(Metric)   (Concept)-[:RELATES_TO]->(Concept)
// Concepts and datasets are shared between papers. Everything else belongs to one paper.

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
  for (const [label, property] of [['Paper', 'uid'], ['Finding', 'uid'], ['Chunk', 'uid'], ['Metric', 'uid'], ['Concept', 'key'], ['Dataset', 'key']]) {
    await driver.executeQuery(`CREATE CONSTRAINT IF NOT EXISTS FOR (n:${label}) REQUIRE n.${property} IS UNIQUE`)
  }
}

export const closeGraph = () => driver.close()

export async function savePaperGraph(paper: { uid: string; title: string }, graph: Extraction) {
  const findings = graph.findings.map((f, i) => ({ ...f, uid: `${paper.uid}_f${i}` }))
  const params = {
    paper,
    concepts: graph.concepts,
    relations: graph.relations,
    findings: findings.map(({ uid, claim, evidence }) => ({ uid, claim, evidence: { ...evidence } })),
    about: findings.flatMap((f) => f.concepts.map((key) => ({ finding: f.uid, key }))),
    datasets: findings.flatMap((f) => f.datasets.map((d) => ({ finding: f.uid, ...d }))),
    metrics: findings.flatMap((f) => f.metrics.map((m, i) => ({ finding: f.uid, uid: `${f.uid}_m${i}`, ...m }))),
  }
  const session = driver.session()
  try {
    await session.executeWrite(async (tx) => {
      await tx.run('MERGE (p:Paper {uid: $paper.uid}) SET p.title = $paper.title', params)
      await tx.run(
        `MATCH (p:Paper {uid: $paper.uid}) UNWIND $concepts AS c
         MERGE (n:Concept {key: c.key}) ON CREATE SET n.name = c.name
         MERGE (p)-[r:PROPOSES]->(n) SET r.description = c.description`, params)
      await tx.run(
        `MATCH (p:Paper {uid: $paper.uid}) UNWIND $findings AS f
         MERGE (e:Chunk {uid: f.evidence.uid}) ON CREATE SET e.paper_uid = p.uid, e.page = f.evidence.page, e.text = f.evidence.text
         CREATE (p)-[:FINDS]->(:Finding {uid: f.uid, paper_uid: p.uid, claim: f.claim})-[:EVIDENCED_BY]->(e)`, params)
      await tx.run(
        `UNWIND $about AS a MATCH (f:Finding {uid: a.finding}), (c:Concept {key: a.key}) MERGE (f)-[:ABOUT]->(c)`, params)
      await tx.run(
        `MATCH (p:Paper {uid: $paper.uid}) UNWIND $datasets AS d MATCH (f:Finding {uid: d.finding})
         MERGE (n:Dataset {key: d.key}) ON CREATE SET n.name = d.name
         MERGE (f)-[:TESTED_ON]->(n) MERGE (p)-[:EVALUATES_ON]->(n)`, params)
      await tx.run(
        `UNWIND $metrics AS m MATCH (f:Finding {uid: m.finding})
         CREATE (f)-[:REPORTS_METRIC]->(:Metric {uid: m.uid, paper_uid: $paper.uid, name: m.name, value: m.value})`, params)
      await tx.run(
        `UNWIND $relations AS r MATCH (a:Concept {key: r.source}), (b:Concept {key: r.target})
         MERGE (a)-[:RELATES_TO {type: r.type, paper_uid: $paper.uid}]->(b)`, params)
    })
  } finally {
    await session.close()
  }
}

export async function deletePaperGraph(paperUids: string[]) {
  const session = driver.session()
  try {
    await session.executeWrite(async (tx) => {
      await tx.run('MATCH (n:Paper|Finding|Chunk|Metric) WHERE n.uid IN $uids OR n.paper_uid IN $uids DETACH DELETE n', { uids: paperUids })
      await tx.run('MATCH (:Concept)-[r:RELATES_TO]->(:Concept) WHERE r.paper_uid IN $uids DELETE r', { uids: paperUids })
      await tx.run('MATCH (n:Concept|Dataset) WHERE NOT (n)<--(:Paper) DETACH DELETE n')
    })
  } finally {
    await session.close()
  }
}

const nodeId = (node: Node) => {
  const label = node.labels[0]
  if (label === 'Concept' || label === 'Dataset') return `${label.toLowerCase()}:${node.properties.key}`
  return String(node.properties.uid)
}

function toGraphData(paths: Path[]): GraphData {
  const nodes = new Map<string, GraphData['nodes'][number]>()
  const edges = new Map<string, GraphData['edges'][number]>()
  const add = (node: Node) => {
    const id = nodeId(node)
    const label = node.labels[0] === 'Chunk' ? 'Evidence' : (node.labels[0] ?? '')
    if (!nodes.has(id)) nodes.set(id, { id, label, properties: { ...node.properties } })
    return id
  }
  for (const path of paths) {
    add(path.start)
    for (const { start, relationship, end } of path.segments) {
      // A path can walk a relationship backwards, so read the direction from the relationship.
      const forward = relationship.startNodeElementId === start.elementId
      const [source, target] = forward ? [add(start), add(end)] : [add(end), add(start)]
      edges.set(`${source} ${relationship.type} ${target}`, { source, target, type: relationship.type })
      const concept = nodes.get(target)
      if (relationship.type === 'PROPOSES' && concept) concept.properties.description ??= relationship.properties.description
    }
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] }
}

export async function readPaperGraph(paperUids: string[]): Promise<GraphData> {
  const { records } = await driver.executeQuery(
    `MATCH path = (p:Paper) WHERE p.uid IN $uids RETURN path
     UNION ALL MATCH path = (p:Paper)-[:PROPOSES|EVALUATES_ON|FINDS]->() WHERE p.uid IN $uids RETURN path
     UNION ALL MATCH path = (f:Finding)-->() WHERE f.paper_uid IN $uids RETURN path
     UNION ALL MATCH path = (:Concept)-[r:RELATES_TO]->(:Concept) WHERE r.paper_uid IN $uids RETURN path`,
    { uids: paperUids },
    { routing: neo4j.routing.READ },
  )
  return toGraphData(records.map((r) => r.get('path')))
}

// The part of the graph behind an answer: the findings its sources support, and what those are about.
export async function readEvidenceGraph(chunkUids: string[]): Promise<GraphData> {
  const { records } = await driver.executeQuery(
    `MATCH path = (p:Paper)-[:FINDS]->(f:Finding)-->() WHERE EXISTS { (f)-[:EVIDENCED_BY]->(e:Chunk) WHERE e.uid IN $uids } RETURN path
     UNION ALL MATCH path = (p:Paper)-[:PROPOSES]->(:Concept)<-[:ABOUT]-(f:Finding)<-[:FINDS]-(p)
       WHERE EXISTS { (f)-[:EVIDENCED_BY]->(e:Chunk) WHERE e.uid IN $uids } RETURN path`,
    { uids: chunkUids },
    { routing: neo4j.routing.READ },
  )
  return toGraphData(records.map((r) => r.get('path')))
}

// Walks passage -> finding -> shared concept or dataset -> other finding -> its passage.
// Sharing something rare counts more than sharing something most findings mention.
export async function findRelatedChunks(chunkUids: string[], paperUids: string[], limit: number) {
  const { records } = await driver.executeQuery(
    `MATCH (e:Chunk)<-[:EVIDENCED_BY]-(:Finding)-[:ABOUT|TESTED_ON]->(shared)<-[:ABOUT|TESTED_ON]-(:Finding)-[:EVIDENCED_BY]->(other:Chunk)
     WHERE e.uid IN $uids AND NOT other.uid IN $uids AND other.paper_uid IN $papers
     WITH DISTINCT other, shared
     WITH other, shared, COUNT { (shared)<-[:ABOUT|TESTED_ON]-(:Finding) } AS mentions
     RETURN other.uid AS uid, collect(shared.name) AS via, sum(1.0 / mentions) AS score
     ORDER BY score DESC, uid LIMIT toInteger($limit)`,
    { uids: chunkUids, papers: paperUids, limit },
    { routing: neo4j.routing.READ },
  )
  return records.map((r) => ({ uid: r.get('uid') as string, via: r.get('via') as string[] }))
}

// Findings about a concept or dataset, an exact name first. Without a match, the names worth trying.
export async function findFindings(topic: string, paperUids: string[], limit: number) {
  const params = { key: toKey(topic), papers: paperUids, limit }
  const read = { routing: neo4j.routing.READ }
  const { records } = await driver.executeQuery(
    `MATCH (n:Concept|Dataset)<-[:ABOUT|TESTED_ON]-(f:Finding)-[:EVIDENCED_BY]->(e:Chunk)
     WHERE n.key CONTAINS $key AND f.paper_uid IN $papers
     WITH f, e, min(size(n.key)) AS closeness ORDER BY closeness, f.uid LIMIT toInteger($limit)
     OPTIONAL MATCH (f)-[:REPORTS_METRIC]->(m:Metric)
     RETURN f.claim AS claim, e.uid AS chunkUid, closeness, f.uid AS uid, collect(m.name + ' = ' + m.value) AS metrics
     ORDER BY closeness, uid`,
    params,
    read,
  )
  if (records.length > 0) {
    const findings = records.map((r) => ({
      claim: r.get('claim') as string,
      chunkUid: r.get('chunkUid') as string,
      metrics: r.get('metrics') as string[],
    }))
    return { findings, suggestions: [] }
  }
  const names = await driver.executeQuery(
    `MATCH (n:Concept|Dataset)<-[:ABOUT|TESTED_ON]-(f:Finding) WHERE f.paper_uid IN $papers
     RETURN n.name AS name, count(f) AS mentions ORDER BY mentions DESC, name LIMIT 25`,
    params,
    read,
  )
  return { findings: [], suggestions: names.records.map((r) => r.get('name') as string) }
}
