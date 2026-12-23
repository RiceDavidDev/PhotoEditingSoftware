import { useEffect, useMemo, useRef, useState } from 'react'
import { defaultSettings } from '@shared/settings'
import type { DevelopSettings, Photo } from '@shared/types'
import { FULL_CROP, mirror, outputSize, turnCrop, turnedSize } from '../gpu/geometry'
import { DevelopRenderer } from '../gpu/renderer'
import { decodePhoto, type ShotInfo } from '../image/decode'
import { encodeImage, renderPhoto } from '../image/render'
import { Filmstrip } from '../library/Filmstrip'
import { refreshThumb } from '../library/thumbs'
import { activePhoto, adjust, commit, complain, copyLook, edit, pasteLook, redo, say, settingsOf, undo, useStore } from '../store'
import { RatingControls } from '../ui/Rating'
import { Slider } from '../ui/Slider'
import { CropOverlay } from './CropOverlay'
import { Histogram } from './Histogram'
import { Panels } from './Panels'
import { PresetList } from './PresetList'
import { useViewport } from './useViewport'

interface Loaded {
  id: string
  width: number
  height: number
  info: ShotInfo
}

const ASPECTS: [string, (original: number) => number | null][] = [
  ['Free', () => null],
  ['Original', (original) => original],
  ['1 : 1', () => 1],
  ['4 : 5', () => 4 / 5],
  ['3 : 2', () => 3 / 2],
  ['16 : 9', () => 16 / 9]
]

function describe({ camera, iso, shutter, aperture, focalLength }: ShotInfo): string {
  return [
    camera,
    shutter && (shutter < 0.4 ? `1/${Math.round(1 / shutter)} s` : `${Number(shutter.toFixed(1))} s`),
    aperture && `f/${Number(aperture.toFixed(1))}`,
    focalLength && `${Math.round(focalLength)} mm`,
    iso && `ISO ${iso}`
  ]
    .filter(Boolean)
    .join('  ·  ')
}

export function DevelopView() {
  const photo = useStore(activePhoto)
  if (!photo) return <p className="empty">Choose a photo in the library first.</p>
  return <Developer photo={photo} />
}

function Developer({ photo }: { photo: Photo }) {
  const settings = useMemo(() => settingsOf(photo), [photo])
  const [area, setArea] = useState<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [renderer, setRenderer] = useState<DevelopRenderer | null>(null)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [histogram, setHistogram] = useState<ImageData | null>(null)
  const [before, setBefore] = useState(false)
  const [cropping, setCropping] = useState(false)
  const [aspectName, setAspectName] = useState('Free')
  const { past, future, copied } = useStore()

  // One renderer lives as long as the view. Its canvas is made here, not in
  // JSX, because a canvas can't be reused once its GPU context is released.
  useEffect(() => {
    if (!area) return
    const canvas = document.createElement('canvas')
    area.prepend(canvas)
    canvasRef.current = canvas
    let made: DevelopRenderer | null = null
    try {
      made = new DevelopRenderer(canvas)
      setRenderer(made)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error))
    }
    return () => {
      made?.dispose()
      canvas.remove()
      setRenderer(null)
      setLoaded(null)
    }
  }, [area])

  // Decode the photo whenever a different one is opened.
  const photoRef = useRef(photo)
  photoRef.current = photo
  useEffect(() => {
    if (!renderer) return
    let current = true
    let original = ''
    setFailure(null)
    decodePhoto(photoRef.current, renderer.maxSize).then(
      ({ source, info }) => {
        if (current) {
          renderer.load(source)
          original = JSON.stringify(settingsOf(photoRef.current))
          setLoaded({ id: photo.id, width: source.width, height: source.height, info })
        }
        if (source.kind === 'bitmap') source.bitmap.close()
      },
      (error: unknown) => current && setFailure(`Couldn’t open ${photoRef.current.name}. ${error instanceof Error ? error.message : ''}`)
    )
    return () => {
      current = false
      // On the way out, redraw the thumbnail if the photo was edited.
      const latest = useStore.getState().photos.find(({ id }) => id === photo.id)
      if (latest && original && original !== JSON.stringify(settingsOf(latest)) && renderer.hasPhoto) {
        void refreshThumb(latest, renderer.renderPixels(settingsOf(latest), 512)).catch(complain)
      }
    }
  }, [renderer, photo.id])

  const ready = loaded?.id === photo.id ? loaded : null
  const shown = useMemo<DevelopSettings>(() => {
    const base = before ? { ...defaultSettings(), geometry: settings.geometry } : settings
    return cropping ? { ...base, vignette: 0, geometry: { ...base.geometry, crop: FULL_CROP } } : base
  }, [settings, before, cropping])
  const size = useMemo(() => {
    if (!ready) return null
    const [width, height] = outputSize(ready.width, ready.height, shown.geometry)
    return { width, height }
  }, [ready, shown.geometry])
  const viewport = useViewport(area, size, `${photo.id}${cropping}`)
  const { canvas, view, ratio } = viewport

  useEffect(() => {
    const element = canvasRef.current
    if (!renderer || !element) return
    element.style.visibility = ready ? 'visible' : 'hidden'
    if (!ready) return
    // Several changes can arrive per screen refresh; draw only the last one.
    const frame = requestAnimationFrame(() => {
      if (element.width !== canvas.width) element.width = canvas.width
      if (element.height !== canvas.height) element.height = canvas.height
      renderer.show(shown, view)
    })
    return () => cancelAnimationFrame(frame)
  }, [renderer, ready, shown, view.x, view.y, view.width, view.height, canvas.width, canvas.height])

  useEffect(() => {
    if (!renderer || !ready) return setHistogram(null)
    const frame = requestAnimationFrame(() => setHistogram(renderer.renderPixels(shown, 256)))
    return () => cancelAnimationFrame(frame)
  }, [renderer, ready, shown])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement && event.target.type !== 'range') return
      if (event.key === '\\') setBefore((value) => !value)
      if (event.key === 'r' && !event.ctrlKey && !event.metaKey) setCropping((value) => !value)
      if (event.key === 'Escape' || event.key === 'Enter') setCropping(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // Finish any half-done drag before leaving.
  useEffect(() => commit, [])

  const { geometry } = settings
  const setGeometry = (change: Partial<DevelopSettings['geometry']>) =>
    edit((s) => ({ ...s, geometry: { ...s.geometry, ...change } }))
  const original = ready ? turnedSize(ready.width, ready.height, geometry) : [3, 2]
  const originalAspect = original[0]! / original[1]!
  const aspect = ASPECTS.find(([name]) => name === aspectName)![1](originalAspect)
  const chooseAspect = (name: string) => {
    setAspectName(name)
    const wanted = ASPECTS.find(([other]) => other === name)![1](originalAspect)
    if (!wanted) return
    const shape = wanted / originalAspect
    const w = Math.min(1, shape)
    const h = Math.min(1, 1 / shape)
    setGeometry({ crop: { x: (1 - w) / 2, y: (1 - h) / 2, w, h } })
  }

  const [sending, setSending] = useState(false)
  const editInLayers = async () => {
    setSending(true)
    try {
      const pixels = await renderPhoto(photo)
      await window.api.editInLayers(photo.name.replace(/\.[^.]+$/, '.png'), await encodeImage(pixels, 'image/png'))
      say('Opening a copy in the Photoshop side.')
    } catch (error) {
      complain(error)
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="develop">
      <aside className="left">
        <PresetList canSave />
        <h2>Settings</h2>
        <div className="stack">
          <button onClick={copyLook}>Copy settings</button>
          <button disabled={!copied} onClick={pasteLook}>
            Paste settings
          </button>
          <button onClick={() => edit(defaultSettings)}>Reset photo</button>
        </div>
      </aside>

      <main className="stage">
        <div className="toolbar">
          <button disabled={!past.length} onClick={undo}>
            Undo
          </button>
          <button disabled={!future.length} onClick={redo}>
            Redo
          </button>
          <button aria-pressed={before} title="Press \" onClick={() => setBefore(!before)}>
            Before
          </button>
          <button aria-pressed={cropping} title="Press R" onClick={() => setCropping(!cropping)}>
            Crop
          </button>
          <span className="push" />
          <button aria-pressed={viewport.fitted} onClick={viewport.fit}>
            Fit
          </button>
          <button onClick={viewport.actualSize}>100%</button>
          <output>{Math.round(viewport.scale * 100)}%</output>
          <button disabled={!ready || sending} onClick={() => void editInLayers()}>
            {sending ? 'Sending…' : 'Edit in layers'}
          </button>
        </div>
        <div ref={setArea} className="canvas-area" {...(cropping ? {} : viewport.handlers)}>
          {!ready && !failure && <p className="empty">Opening {photo.name}…</p>}
          {failure && <p className="empty">{failure}</p>}
          {before && <span className="badge">Before</span>}
          {cropping && ready && (
            <CropOverlay
              crop={geometry.crop}
              aspect={aspect}
              frame={{ x: view.x / ratio, y: view.y / ratio, width: view.width / ratio, height: view.height / ratio }}
            />
          )}
        </div>
        {cropping ? (
          <div className="toolbar crop-tools">
            <label>
              Shape{' '}
              <select value={aspectName} onChange={(event) => chooseAspect(event.target.value)}>
                {ASPECTS.map(([name]) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
            <Slider
              label="Straighten"
              min={-45}
              max={45}
              step={0.1}
              value={geometry.straighten}
              onChange={(straighten) => adjust((s) => ({ ...s, geometry: { ...s.geometry, straighten } }))}
              onCommit={commit}
            />
            <button onClick={() => setGeometry(turnCrop(geometry))}>Rotate right</button>
            <button onClick={() => setGeometry(mirror(geometry))}>Flip</button>
            <button onClick={() => setGeometry(defaultSettings().geometry)}>Reset crop</button>
            <button className="primary" onClick={() => setCropping(false)}>
              Done
            </button>
          </div>
        ) : (
          <div className="toolbar">
            <RatingControls rating={photo.rating} flagged={photo.flag} />
            <span className="push info">{ready ? `${size!.width} × ${size!.height}` : ''}</span>
          </div>
        )}
      </main>

      <aside className="right">
        <Histogram image={histogram} settings={settings} />
        <p className="info">{ready ? describe(ready.info) || photo.name : photo.name}</p>
        <Panels settings={settings} />
      </aside>
      <Filmstrip />
    </div>
  )
}
