import React, { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { readExperiments, retryExperiments } from '../api.ts'
import { Citation, Experiment } from '../types.ts'

interface ExperimentsPanelProps {
  libraryUid: string
  onOpenSource: (source: Citation) => void
}

const toSource = (e: Experiment): Citation => ({ number: 0, chunk_uid: e.chunk_uid, paper_uid: e.paper_uid, title: e.title, text: e.quote, page_number: e.page_number })

/** What the papers of the project tested, next to each other. */
export const ExperimentsPanel: React.FC<ExperimentsPanelProps> = ({ libraryUid, onOpenSource }) => {
  const [failure, setFailure] = useState<string | null>(null)
  const { data, error, refetch } = useQuery({
    queryKey: ['experiments', libraryUid],
    queryFn: () => readExperiments(libraryUid),
    refetchInterval: ({ state }) => (state.data?.waiting ? 5000 : false),
  })
  const retry = async () => {
    setFailure(null)
    await retryExperiments(libraryUid).then(() => refetch(), (reason: unknown) => setFailure(reason instanceof Error ? reason.message : String(reason)))
  }
  const problem = failure ?? error?.message
  if (!data) return <div className="panel-empty" role={problem ? 'alert' : undefined}>{problem ?? 'Loading the experiments...'}</div>

  return (
    <div className="review-scroll">
      {problem && <p role="alert" className="review-problem">{problem}</p>}
      <p className="review-quiet">What each paper tested itself, not what it only mentions. An AI reads this from the paper, so check the page before you use it.</p>
      {data.waiting > 0 && <p role="status" className="review-quiet">Still reading {data.waiting} paper{data.waiting === 1 ? '' : 's'}. This goes on in the background.</p>}
      {data.failed.length > 0 && (
        <p className="review-quiet" title={data.failed.map((p) => `${p.title}: ${p.error}`).join('\n')}>
          Could not be read: {data.failed.map((p) => p.title).join(', ')}. <button type="button" className="link-button" onClick={retry}>Try again</button>
        </p>
      )}
      {data.experiments.length === 0 && data.waiting === 0 && <p className="review-quiet">No experiments were found in the papers of this project.</p>}
      {data.experiments.length > 0 && (
        <div className="experiments">
          <table>
            <thead><tr><th>Data</th><th>Method</th><th>Compared with</th><th>Measured</th><th>Paper</th></tr></thead>
            <tbody>
              {data.experiments.map((e) => (
                <tr key={`${e.chunk_uid} ${e.method} ${e.dataset}`}>
                  <td>{e.dataset}</td>
                  <td>{e.method}</td>
                  <td>{e.baselines.join(', ') || 'Not found'}</td>
                  <td>{e.metrics.map((m) => (m.value ? `${m.name} ${m.value}` : m.name)).join(', ') || 'Not found'}</td>
                  <td><button type="button" className="link-button" title={e.title} onClick={() => onOpenSource(toSource(e))}>{e.title.split(':')[0]}, page {e.page_number}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
