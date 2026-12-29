import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { type PDFDocumentProxy, GlobalWorkerOptions, getDocument } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = workerUrl

export const paperFile = (paperUid: string) => `/api/papers/${encodeURIComponent(paperUid)}/file`

export function usePdf(address: string): { pdf: PDFDocumentProxy | null; error: Error | null } {
  const { data: bytes, error: downloadError } = useQuery<ArrayBuffer>({
    queryKey: ['pdf', address],
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      const res = await fetch(address)
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.detail ?? `The server answered with status ${res.status}.`)
      return res.arrayBuffer()
    },
  })

  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [openError, setOpenError] = useState<Error | null>(null)
  useEffect(() => {
    if (!bytes) return
    let closed = false
    const task = getDocument({
      data: new Uint8Array(bytes.slice(0)), // pdf.js takes ownership of the buffer.
      cMapUrl: '/pdfjs/cmaps/',
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/',
      iccUrl: '/pdfjs/iccs/',
    })
    task.promise.then(
      (opened) => !closed && setPdf(opened),
      (reason: unknown) => !closed && setOpenError(reason instanceof Error ? reason : new Error(String(reason))),
    )
    return () => {
      closed = true
      setPdf(null)
      setOpenError(null)
      void task.destroy()
    }
  }, [bytes])

  return { pdf, error: downloadError ?? openError }
}
