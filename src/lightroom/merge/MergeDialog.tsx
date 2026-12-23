import { useEffect, useRef, useState } from 'react'
import { defaultSettings } from '@shared/settings'
import { decodePhoto } from '../image/decode'
import { asDeep } from '../image/deep'
import { renderSource } from '../image/render'
import { addMerged, reasonOf, useStore } from '../store'
import type { MergeOptions, MergePhoto, MergeReply, MergeRequest } from './merge.worker'
import type { Shape } from './panorama'

const SHAPES: Record<Shape, string> = { cylinder: 'Cylinder', sphere: 'Sphere', flat: 'Flat' }
/** Together, the photos may hold this many pixels. Larger ones are halved, to fit in memory. */
const MOST = 260e6
/** Merged HDR photos open with their bright and dark parts already brought into view. */
const HDR_LOOK = { ...defaultSettings(), highlights: -50, shadows: 30 }

export function MergeDialog({ kind }: { kind: 'hdr' | 'panorama' }) {
  const [photos] = useState(() => {
    const { photos, selected } = useStore.getState()
    return photos.filter(({ id }) => selected.includes(id)).filter((photo, i, all) => all.findIndex(({ path }) => path === photo.path) === i)
  })
  const [busy, setBusy] = useState<{ text: string; done: number } | null>({ text: 'Opening the photos', done: 0 })
  const [problem, setProblem] = useState<string | null>(null)
  const [plan, setPlan] = useState<{ shapes: Shape[]; left: number[] } | null>(null)
  const [size, setSize] = useState<[number, number] | null>(null)
  const [options, setOptions] = useState<MergeOptions>({ removeMovement: true, shape: null, crop: true })
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const worker = useRef<Worker | null>(null)
  const close = () => useStore.setState({ merging: null })
  const ask = (request: MergeRequest, transfer: Transferable[] = []) => worker.current?.postMessage(request, transfer)

  useEffect(() => {
    dialog.current!.showModal()
    const running = new Worker(new URL('./merge.worker.ts', import.meta.url), { type: 'module' })
    worker.current = running
    let stopped = false
    const fail = (error: unknown) => {
      if (stopped) return
      setProblem(reasonOf(error))
      setBusy(null)
    }
    running.onerror = (event) => fail(event.message || 'There wasn’t enough memory. Try fewer photos.')
    running.onmessage = async ({ data }: MessageEvent<MergeReply>) => {
      if (data.type === 'progress') setBusy(data)
      else if (data.type === 'error') fail(data.message)
      else if (data.type === 'planned') {
        setPlan(data)
        ask({ do: 'preview', options })
      } else if (data.type === 'preview') {
        const { picture, note } = data
        const image = await renderSource({ kind: 'deep', ...picture, ...note }, kind === 'hdr' ? HDR_LOOK : defaultSettings())
        if (stopped || !canvas.current) return
        ;[canvas.current.width, canvas.current.height] = [image.width, image.height]
        canvas.current.getContext('2d')!.putImageData(image, 0, 0)
        setSize([data.width, data.height])
        setBusy(null)
      } else {
        setBusy({ text: 'Saving', done: 1 })
        const name = photos[0]!.name.replace(/\.[^.]+$/, '')
        const added = await addMerged(photos[0]!.id, `${name}-${kind === 'hdr' ? 'HDR' : 'Panorama'}.tif`, data.bytes, kind === 'hdr' ? HDR_LOOK : null).catch(fail)
        if (added) close()
        else if (!stopped) setBusy(null)
      }
    }
    const load = async () => {
      for (const [i, photo] of photos.entries()) {
        setBusy({ text: `Opening ${photo.name}`, done: i / photos.length })
        const { source, details } = await decodePhoto(photo, 16384)
        if (stopped) return
        const picture = asDeep(source, MOST / photos.length)
        const added: MergePhoto = {
          picture,
          details,
          raw: source.kind === 'raw' || (source.kind === 'deep' && source.contrast > 0),
          gain: source.kind === 'raw' ? source.baseGain : source.kind === 'deep' ? source.gain : 1,
          contrast: source.kind === 'raw' ? 0.4 : source.kind === 'deep' ? source.contrast : 0
        }
        ask({ do: 'add', photo: added }, [picture.pixels.buffer])
      }
      ask({ do: 'plan', kind })
    }
    load().catch(fail)
    return () => {
      stopped = true
      running.terminate()
      worker.current = null
    }
  }, [])

  const change = (next: MergeOptions) => {
    setOptions(next)
    setBusy({ text: 'Updating the preview', done: 0 })
    ask({ do: 'preview', options: next })
  }
  const megapixels = size && (size[0] * size[1]) / 1e6

  return (
    <dialog ref={dialog} className="merge" onCancel={(event) => (event.preventDefault(), close())}>
      <h1>{kind === 'hdr' ? `Merge ${photos.length} photos to HDR` : `Join ${photos.length} photos into a panorama`}</h1>
      <div className="merge-preview">
        <canvas ref={canvas} hidden={!size} aria-label="Preview" />
        {problem && <p role="alert">{problem}</p>}
      </div>
      {busy ? (
        <label className="merge-progress">
          {busy.text}
          <progress max={1} value={busy.done} />
        </label>
      ) : (
        size && (
          <div className="merge-options">
            {kind === 'hdr' ? (
              <label className="check">
                <input type="checkbox" checked={options.removeMovement} onChange={(event) => change({ ...options, removeMovement: event.target.checked })} />
                Remove ghosts of things that moved
              </label>
            ) : (
              <>
                <label>
                  Shape
                  <select value={options.shape ?? ''} onChange={(event) => change({ ...options, shape: (event.target.value || null) as Shape | null })}>
                    <option value="">Automatic ({SHAPES[plan!.shapes[0]!]})</option>
                    {plan!.shapes.map((shape) => (
                      <option key={shape} value={shape}>
                        {SHAPES[shape]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="check">
                  <input type="checkbox" checked={options.crop} onChange={(event) => change({ ...options, crop: event.target.checked })} />
                  Crop off the uneven edges
                </label>
              </>
            )}
            <span className="hint">
              {size[0]} × {size[1]}, {megapixels!.toFixed(megapixels! < 10 ? 1 : 0)} megapixels. The preview is small, and the saved photo is sharper.
              {plan!.left.length > 0 && ` Left out because nothing matched: ${plan!.left.map((i) => photos[i]!.name).join(', ')}.`}
            </span>
          </div>
        )
      )}
      <div className="actions">
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button
          className="primary"
          disabled={!size || busy !== null}
          onClick={() => {
            setProblem(null)
            setBusy({ text: 'Merging at full size', done: 0 })
            ask({ do: 'save', options })
          }}
        >
          Save as a new photo
        </button>
      </div>
    </dialog>
  )
}
