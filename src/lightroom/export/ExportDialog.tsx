import { useEffect, useRef, useState } from 'react'
import { buildExif, embedExif, type Keep } from '../image/metadata'
import { encodeImage, renderWithDetails, type ExportFormat } from '../image/render'
import { complain, useStore } from '../store'

const EXTENSION: Record<ExportFormat, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

type Progress = { done: number; failed: string[]; finished: boolean; total: number } | null

export function ExportDialog() {
  const { photos, selected, activeId, view } = useStore()
  const ids = view === 'develop' && activeId ? [activeId] : selected
  const [format, setFormat] = useState<ExportFormat>('image/jpeg')
  const [quality, setQuality] = useState(90)
  const [longEdge, setLongEdge] = useState('')
  const [suffix, setSuffix] = useState('')
  const [keep, setKeep] = useState<Keep>('no-location')
  const [progress, setProgress] = useState<Progress>(null)
  const cancelled = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current!.showModal()
    return () => {
      cancelled.current = true
    }
  }, [])
  const running = progress !== null && !progress.finished
  const close = () => useStore.setState({ exporting: false })

  const run = async () => {
    if (!(await window.api.export.chooseFolder())) return
    cancelled.current = false
    const batch = photos.filter((photo) => ids.includes(photo.id))
    const state = { done: 0, failed: [] as string[], finished: false, total: batch.length }
    setProgress({ ...state })
    for (const photo of batch) {
      if (cancelled.current) break
      try {
        const { image, details } = await renderWithDetails(photo, Number(longEdge) > 0 ? Number(longEdge) : Infinity)
        const version = photo.version ? ` v${photo.version}` : ''
        const name = `${photo.name.replace(/\.[^.]+$/, '')}${version}${suffix}.${EXTENSION[format]}`
        let bytes = await encodeImage(image, format, quality / 100)
        if (keep !== 'none') {
          bytes = embedExif(bytes, format, buildExif(details, keep, image.width, image.height, photo.keywords), image.width, image.height)
        }
        await window.api.export.writeFile(name, bytes)
        state.done++
      } catch {
        // One bad file shouldn't stop the rest; it is listed at the end.
        state.failed.push(photo.name)
      }
      setProgress({ ...state })
    }
    setProgress({ ...state, finished: true })
  }

  return (
    <dialog ref={dialog} onCancel={(event) => (running ? event.preventDefault() : close())}>
      <h1>
        Export {ids.length} {ids.length === 1 ? 'photo' : 'photos'}
      </h1>
      {progress ? (
        <>
          <progress max={progress.total} value={progress.done + progress.failed.length} />
          <p>
            {progress.done} of {progress.total} saved.
            {progress.failed.length > 0 && ` Couldn’t export: ${progress.failed.join(', ')}.`}
          </p>
          <div className="actions">
            {running ? (
              <button onClick={() => (cancelled.current = true)}>Stop</button>
            ) : (
              <>
                <button onClick={() => void window.api.export.reveal()}>Show in folder</button>
                <button className="primary" onClick={close}>
                  Done
                </button>
              </>
            )}
          </div>
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            run().catch(complain)
          }}
        >
          <label>
            Format
            <select value={format} onChange={(event) => setFormat(event.target.value as ExportFormat)}>
              <option value="image/jpeg">JPEG</option>
              <option value="image/png">PNG</option>
              <option value="image/webp">WebP</option>
            </select>
          </label>
          {format !== 'image/png' && (
            <label>
              Quality
              <input type="number" min={1} max={100} required value={quality} onChange={(event) => setQuality(Number(event.target.value))} />
            </label>
          )}
          <label>
            Longest side in pixels
            <input type="number" min={16} placeholder="Full size" value={longEdge} onChange={(event) => setLongEdge(event.target.value)} />
          </label>
          <label>
            Add to file name
            <input value={suffix} placeholder="Nothing" pattern={'[^\\\\\\/:*?"<>\\|]*'} title="Leave out \ / : * ? &quot; < > |" onChange={(event) => setSuffix(event.target.value)} />
          </label>
          <label>
            Camera details
            <select value={keep} onChange={(event) => setKeep(event.target.value as Keep)}>
              <option value="no-location">All but location</option>
              <option value="all">All</option>
              <option value="none">None</option>
            </select>
          </label>
          <div className="actions">
            <button type="button" onClick={close}>
              Cancel
            </button>
            <button className="primary">Choose folder and export</button>
          </div>
        </form>
      )}
    </dialog>
  )
}
