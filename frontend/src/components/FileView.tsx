import React, { Fragment, useEffect, useRef, useState } from 'react'
import { Download, Pencil, Sparkles } from 'lucide-react'
import { changeFile, readBibtex } from '../api.ts'
import { FILE_KINDS } from '../tasks.ts'
import { download, fileName, plainHtml, wordPage } from '../to-word.ts'
import { Citation, ProjectFile } from '../types.ts'
import { CitationContext } from './CitationMark.tsx'
import { AiEdit } from './AiEdit.tsx'
import { FileEditor, type ShownBlock, copyShown } from './FileEditor.tsx'
import { MarkdownText } from './MarkdownText.tsx'
import { ReviewEvidence } from './ReviewEvidence.tsx'

interface FileViewProps {
  file: ProjectFile
  onChanged: (file: ProjectFile) => void
  onUnsaved: (has: boolean) => void
  paperTitle: (source: Citation) => string
  onOpenSource: (source: Citation) => void
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'long' })

/** Shows one file, and lets the user change it. */
export const FileView: React.FC<FileViewProps> = ({ file, onChanged, onUnsaved, paperTitle, onOpenSource }) => {
  const [draft, setDraft] = useState<{ title: string; content: string } | null>(null)
  /** What the page showed when the user started to type in it, or null to edit the Markdown. */
  const [shownBlocks, setShownBlocks] = useState<ShownBlock[] | null>(null)
  const blocksRef = useRef<HTMLDivElement | null>(null)
  /** The blocks that the AI should change. */
  const [picked, setPicked] = useState<{ from: number; to: number } | null>(null)
  const [isAsking, setIsAsking] = useState(false)
  const [isBusy, setIsBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const hasChanges = draft !== null && (draft.title !== file.title || draft.content !== file.content)
  useEffect(() => {
    onUnsaved(hasChanges)
    if (!hasChanges) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('beforeunload', warn)
      onUnsaved(false)
    }
  }, [hasChanges])

  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!draft) return
    setProblem(null)
    setIsBusy(true)
    try {
      onChanged(await changeFile(file, draft))
      setDraft(null)
    } catch (error) {
      setProblem(messageOf(error))
    } finally {
      setIsBusy(false)
    }
  }

  const edit = (asMarkdown: boolean) => {
    setPicked(null)
    setShownBlocks(asMarkdown ? null : copyShown(file.blocks, blocksRef.current?.querySelectorAll<HTMLElement>('.file-block > .md-body') ?? []))
    setDraft({ title: file.title, content: file.content })
  }

  const saveWord = () => download(fileName(file.title, 'doc'), 'application/msword',
    wordPage(file.title, plainHtml(blocksRef.current?.querySelectorAll<HTMLElement>('.file-block > .md-body') ?? []), file.content, file.citations, paperTitle))

  const saveBibtex = async () => {
    setProblem(null)
    setIsBusy(true)
    try {
      download(fileName(file.title, 'bib'), 'text/plain', await readBibtex(file.file_uid))
    } catch (error) {
      setProblem(messageOf(error))
    } finally {
      setIsBusy(false)
    }
  }

  const cancel = () => {
    if (hasChanges && !window.confirm('Throw away your changes to this file?')) return
    setProblem(null)
    setDraft(null)
  }

  if (draft) {
    return (
      <form onSubmit={save} className="review-column file-editor">
        <label htmlFor="file-title">Title</label>
        <input id="file-title" className="input-field" maxLength={300} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
        {shownBlocks ? (
          <FileEditor blocks={shownBlocks} onChange={(content) => setDraft((d) => d && { ...d, content })} />
        ) : (
          <>
            <label htmlFor="file-content">Text</label>
            <textarea id="file-content" className="input-field" maxLength={200_000} value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} />
          </>
        )}
        {problem && <p role="alert" className="review-problem">{problem}</p>}
        <div className="plan-actions file-save">
          <button type="submit" className="btn-primary" disabled={isBusy || !hasChanges || !draft.title.trim() || !draft.content.trim()}>Save</button>
          <button type="button" className="btn-ghost" onClick={cancel} disabled={isBusy}>Cancel</button>
          <span className="review-quiet">Keep the number behind a sentence: it leads to the page.</span>
        </div>
      </form>
    )
  }

  // A suggestion that waits is shown at its place, also after the page was closed.
  const shown = file.suggestion ?? picked
  const isPicked = (i: number) => shown !== null && i >= shown.from && i <= shown.to
  const pick = (i: number) => setPicked(picked ? { from: Math.min(picked.from, i), to: Math.max(picked.to, i) } : { from: i, to: i })

  const isProposal = file.kind === 'proposal'
  const byHand = file.blocks.filter((b) => b.by_hand).length

  return (
    <CitationContext.Provider value={{ citations: file.citations, paperTitle, onOpenSource }}>
      <article className="review-column review-text">
        <header>
          <h1>{file.title}</h1>
          <p className="review-quiet">
            {FILE_KINDS[file.kind]} · saved {dayOf(file.created_at)}{file.version > 1 && ` · changed ${dayOf(file.updated_at)}`}
          </p>
          <div className="plan-actions" style={{ marginTop: '10px' }}>
            <button type="button" className="btn-secondary" disabled={isAsking} onClick={() => edit(false)}>
              <Pencil style={{ width: 13, height: 13 }} /> Edit
            </button>
            <button type="button" className="btn-ghost" disabled={isAsking} onClick={() => edit(true)} title="For new table rows and formulas">Edit as Markdown</button>
            <button type="button" className="btn-ghost" onClick={saveWord}><Download style={{ width: 13, height: 13 }} /> Word</button>
            <button type="button" className="btn-ghost" disabled={isBusy} onClick={saveBibtex} title="Sends the titles of the cited papers to arXiv, to find their authors and year">
              <Download style={{ width: 13, height: 13 }} /> {isBusy ? 'Asking arXiv…' : 'BibTeX'}
            </button>
            <span className="review-quiet">To let the AI change a part, point at it and choose "Edit with AI".</span>
          </div>
          {problem && <p role="alert" className="review-problem">{problem}</p>}
        </header>

        {byHand > 0 && <p className="review-quiet">{byHand === 1 ? 'One part was' : `${byHand} parts were`} {isProposal ? 'written by you' : 'edited by hand'}. The app has not checked {byHand === 1 ? 'it' : 'them'} against the papers.</p>}

        <div className="file-blocks" ref={blocksRef}>
          {file.blocks.map((block, i) => (
            // Two blocks can hold the same text, and a block has no id.
            <Fragment key={`${i}-${block.text}`}>
              <div className={`file-block ${block.by_hand ? 'by-hand' : ''} ${isPicked(i) ? 'picked' : ''}`}>
                {block.by_hand && <span className="file-mark">{isProposal ? 'Your words' : 'Edited by hand'}</span>}
                <MarkdownText content={block.text} />
                {!file.suggestion && !isPicked(i) && !isAsking && (
                  <button type="button" className="btn-secondary file-pick" onClick={() => pick(i)}>
                    <Sparkles style={{ width: 12, height: 12 }} /> {picked ? 'Add up to here' : 'Edit with AI'}
                  </button>
                )}
              </div>
              {shown?.to === i && <AiEdit file={file} from={shown.from} to={shown.to} onChanged={(changed) => { onChanged(changed); setPicked(null) }} onClose={() => setPicked(null)} onAsking={setIsAsking} paperTitle={paperTitle} onOpenSource={onOpenSource} />}
            </Fragment>
          ))}
        </div>

        {file.review && <ReviewEvidence review={file.review} />}
      </article>
    </CitationContext.Provider>
  )
}
