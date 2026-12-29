import React from 'react'
import { ReviewEvidence as Evidence, ReviewClaim, ReviewLink } from '../types.ts'
import { MarkdownText } from './MarkdownText.tsx'

const LINKS: Record<ReviewLink['kind'], { label: string; pill: string }> = {
  contradicts: { label: 'They disagree', pill: 'pill-rose' },
  conditions: { label: 'Different set-ups, different results', pill: 'pill-amber' },
  supports: { label: 'They agree', pill: 'pill-emerald' },
}

const ORDER = Object.keys(LINKS)

const namesOf = (papers: { title: string }[]) => papers.map((p) => p.title).join(' · ')

/** What a literature review rests on. It is kept as the papers were read, also when the text above it is changed. */
export const ReviewEvidence: React.FC<{ review: Evidence }> = ({ review }) => {
  const claims = new Map(review.claims.map((c) => [c.id, c]))
  const titles = new Map(review.papers.map((p) => [p.paper_uid, p.title]))
  const used = review.papers.length - review.silent.length - review.failed.length
  const links = [...review.links].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))

  const finding = (claim: ReviewClaim) => (
    <>
      <strong>{titles.get(claim.paper_uid)}</strong>
      <MarkdownText content={`${claim.text} [${claim.source}]`} />
      {claim.conditions && <p>Tested with: {claim.conditions}</p>}
    </>
  )
  const find = (id: number) => claims.get(id) ?? []

  return (
    <>
      {review.themes.length > 0 && (
        <section>
          <h2>Findings behind each theme</h2>
          {review.themes.map((theme) => (
            <details key={theme.title}>
              <summary>{theme.title} ({theme.claims.length})</summary>
              <ul className="review-findings">
                {theme.claims.flatMap(find).map((claim) => <li key={claim.id}>{finding(claim)}</li>)}
              </ul>
            </details>
          ))}
        </section>
      )}

        {links.length > 0 && (
          <section>
            <h2>How the papers relate</h2>
            <ul className="review-links">
              {links.map((link) => (
                <li key={`${link.from}-${link.to}`}>
                  <span className={`pill ${LINKS[link.kind].pill}`}>{LINKS[link.kind].label}</span>
                  <p>{link.why}</p>
                  <div className="review-pair">
                    {[link.from, link.to].flatMap(find).map((claim) => <div key={claim.id}>{finding(claim)}</div>)}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="review-coverage">
          <h2>What was read</h2>
          <p>Based only on {used} of the {review.papers.length} papers that were read · ${review.cost.toFixed(3)}</p>
          <p>Each paper was asked:</p>
          <ol>{review.questions.map((question) => <li key={question}>{question}</li>)}</ol>
          {review.silent.length > 0 && <p>No results on this topic: {namesOf(review.silent)}</p>}
          {review.failed.length > 0 && <p role="alert">Could not be read, so they are missing here: {namesOf(review.failed)}</p>}
          <p>
            Left out because a check failed: {review.dropped.claims} findings without a real quote, {review.dropped.links} relations between papers, {review.dropped.sentences} sentences.
          </p>
        </section>
    </>
  )
}
