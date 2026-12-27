import React from 'react'
import { Citation, Review, ReviewClaim, ReviewLink } from '../types.ts'
import { CitationContext } from './CitationMark.tsx'
import { MarkdownText } from './MarkdownText.tsx'

interface ReviewTextProps {
  review: Review
  paperTitle: (source: Citation) => string
  onOpenSource: (source: Citation) => void
}

const LINKS: Record<ReviewLink['kind'], { label: string; pill: string }> = {
  contradicts: { label: 'They disagree', pill: 'pill-rose' },
  conditions: { label: 'Different set-ups, different results', pill: 'pill-amber' },
  supports: { label: 'They agree', pill: 'pill-emerald' },
}

const ORDER = Object.keys(LINKS)

const namesOf = (papers: { title: string }[]) => papers.map((p) => p.title).join(' · ')

export const ReviewText: React.FC<ReviewTextProps> = ({ review, paperTitle, onOpenSource }) => {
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
    <CitationContext.Provider value={{ citations: review.citations, paperTitle, onOpenSource }}>
      <article className="review-column review-text">
        <header>
          <h1>{review.topic}</h1>
          <p className="review-quiet">
            Based only on {used} of the {review.papers.length} papers that were read · {new Date(review.created_at).toLocaleDateString(undefined, { dateStyle: 'long' })} · ${review.cost.toFixed(3)}
          </p>
        </header>

        {review.claims.length === 0 ? (
          <p>These papers report no results on this topic, so there is nothing to review.</p>
        ) : (
          <section>
            <h2>In short</h2>
            <MarkdownText content={review.summary} />
          </section>
        )}

        {review.themes.map((theme) => (
          <section key={theme.title}>
            <h2>{theme.title}</h2>
            {theme.text ? <MarkdownText content={theme.text} /> : <p className="review-quiet">The text of this theme did not match its sources, so only the findings are shown.</p>}
            <details open={!theme.text}>
              <summary>Findings behind this ({theme.claims.length})</summary>
              <ul className="review-findings">
                {theme.claims.flatMap(find).map((claim) => <li key={claim.id}>{finding(claim)}</li>)}
              </ul>
            </details>
          </section>
        ))}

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
          <p>Each paper was asked:</p>
          <ol>{review.questions.map((question) => <li key={question}>{question}</li>)}</ol>
          {review.silent.length > 0 && <p>No results on this topic: {namesOf(review.silent)}</p>}
          {review.failed.length > 0 && <p role="alert">Could not be read, so they are missing here: {namesOf(review.failed)}</p>}
          <p>
            Left out because a check failed: {review.dropped.claims} findings without a real quote, {review.dropped.links} relations between papers, {review.dropped.sentences} sentences.
          </p>
        </section>
      </article>
    </CitationContext.Provider>
  )
}
