import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { defaultSettings } from '@shared/settings'
import type { DevelopSettings, Findable, Photo } from '@shared/types'
import { FULL_CROP, outputSize, turnedSize, warpFor } from '../gpu/geometry'
import { DevelopRenderer, type Overlay } from '../gpu/renderer'
import { decodePhoto, type ShotInfo } from '../image/decode'
import { encodeImage, renderPhoto } from '../image/render'
import { Filmstrip } from '../library/Filmstrip'
import { refreshThumb } from '../library/thumbs'
import { activePhoto, commit, complain, copyLook, edit, matchSelected, pasteLook, redo, say, settingsOf, undo, useStore } from '../store'
import { Icon } from '../ui/Icon'
import { RatingControls } from '../ui/Rating'
import { Tabs } from '../ui/Tabs'
import { autoLight, neutralize } from './auto'
import { brushRadius, useSizeKeys } from './brush'
import { CropOverlay } from './CropOverlay'
import { ASPECTS, CropPanel } from './CropPanel'
import { HealOverlay } from './HealOverlay'
import { HealPanel, removeSpot } from './HealPanel'
import { HistoryList } from './HistoryList'
import { Histogram } from './Histogram'
import type { Lens, OpticsOf } from '../lens/lens'
import { LensPanel } from './LensPanel'
import { MaskOverlay } from './MaskOverlay'
import { findArea, loadAreas } from '../ai/areas'
import { MaskPanel, type Brush } from './MaskPanel'
import { addFound, addMask, growStroke, startStroke } from './masks'
import { PaintLayer } from './PaintLayer'
import { Panels, type EditTab } from './Panels'
import { PresetList } from './PresetList'
import { VersionList } from './VersionList'
import { useViewport } from './useViewport'

interface Loaded {
  id: string
  width: number
  height: number
  info: ShotInfo
  lens: Lens | null
  optics: OpticsOf
}

const TOOLS = [
  ['edit', 'Edit', 'E'],
  ['crop', 'Crop', 'R'],
  ['heal', 'Heal', 'H'],
  ['mask', 'Masks', 'M']
] as const
type Tool = (typeof TOOLS)[number][0]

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
  const [tool, setTool] = useState<Tool>('edit')
  const [picking, setPicking] = useState(false)
  const [editTab, setEditTab] = useState<EditTab>('light')
  const [leftTab, setLeftTab] = useState<'presets' | 'history' | 'versions'>('presets')
  const cropping = tool === 'crop'
  const masking = tool === 'mask'
  const healing = tool === 'heal'
  const choose = (name: Tool) => {
    commit()
    setPicking(false)
    setTool(name)
  }
  const [clipping, setClipping] = useState(false)
  const [maskId, setMaskId] = useState<string | null>(null)
  const [tinted, setTinted] = useState(false)
  const [brush, setBrush] = useState<Brush>({ size: 30, softness: 60, erase: false })
  const [healSize, setHealSize] = useState(12)
  const [spotId, setSpotId] = useState<string | null>(null)
  const [spotPath, setSpotPath] = useState<number[] | null>(null)
  const activeMask = masking ? settings.masks.find(({ id }) => id === maskId) : undefined
  useSizeKeys(healing ? healSize : brush.size, (size) => (healing ? setHealSize(size) : setBrush({ ...brush, size })))
  const [aspectName, setAspectName] = useState('Free')
  const { history, copied, selected, together } = useStore()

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
      ({ source, info, lens, optics }) => {
        if (current) {
          renderer.load(source, optics)
          original = JSON.stringify(settingsOf(photoRef.current))
          setLoaded({ id: photo.id, width: source.width, height: source.height, info, lens, optics })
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

  // Pictures of found areas load separately. Draw again once they are here.
  const areaIds = settings.masks.map(({ area }) => area ?? '').join()
  const [areasReady, setAreasReady] = useState('')
  useEffect(() => {
    loadAreas(settings.masks).then(() => setAreasReady(areaIds), complain)
  }, [areaIds])

  const ready = loaded?.id === photo.id ? loaded : null
  const shown = useMemo<DevelopSettings>(() => {
    const base = before ? { ...defaultSettings(), geometry: settings.geometry, lens: settings.lens } : settings
    return cropping ? { ...base, vignette: 0, geometry: { ...base.geometry, crop: FULL_CROP } } : base
  }, [settings, before, cropping])
  const size = useMemo(() => {
    if (!ready) return null
    const [width, height] = outputSize(ready.width, ready.height, shown.geometry)
    return { width, height }
  }, [ready, shown.geometry])
  const overlay = useMemo<Overlay>(() => ({ clipping, mask: masking && tinted ? maskId : null }), [clipping, masking, tinted, maskId])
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
      renderer.show(shown, view, overlay)
    })
    return () => cancelAnimationFrame(frame)
  }, [renderer, ready, shown, areasReady, overlay, view.x, view.y, view.width, view.height, canvas.width, canvas.height])

  useEffect(() => {
    if (!renderer || !ready) return setHistogram(null)
    const frame = requestAnimationFrame(() => setHistogram(renderer.renderPixels(shown, 256)))
    return () => cancelAnimationFrame(frame)
  }, [renderer, ready, shown, areasReady])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement && event.target.type !== 'range') return
      if (event.key === '\\') setBefore((value) => !value)
      if (event.ctrlKey || event.metaKey) return
      if (event.key === 'e') choose('edit')
      if (event.key === 'r') choose('crop')
      if (event.key === 'm') choose('mask')
      if (event.key === 'h') choose('heal')
      if (event.key === 'j') setClipping((value) => !value)
      if (event.key === 'o') setTinted((value) => !value)
      if (event.key === 'Escape' || event.key === 'Enter') choose('edit')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    if (!healing || !spotId) return
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement && event.target.type !== 'range') return
      if (event.key === 'Delete' || event.key === 'Backspace') removeSpot(spotId)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [healing, spotId])
  // Finish any half-done drag before leaving.
  useEffect(() => commit, [])

  const { geometry } = settings
  const original = ready ? turnedSize(ready.width, ready.height, geometry) : [3, 2]
  const originalAspect = original[0]! / original[1]!
  const aspect = ASPECTS.find(([name]) => name === aspectName)![1](originalAspect)
  const frame = { x: view.x / ratio, y: view.y / ratio, width: view.width / ratio, height: view.height / ratio }
  const warp = useMemo(() => (ready ? warpFor(ready.width, ready.height, shown.geometry, ready.optics(shown.lens)) : null), [ready, shown.geometry, shown.lens])
  const addSpot = () => {
    if (!renderer || !spotPath) return
    const size = brushRadius(healSize)
    const spot = { id: crypto.randomUUID(), points: spotPath, size, ...renderer.chooseSource(settings.spots, spotPath, size) }
    edit((s) => ({ ...s, spots: [...s.spots, spot] }))
    setSpotId(spot.id)
    setSpotPath(null)
  }
  const [finding, setFinding] = useState<Findable | null>(null)
  const find = async (what: Findable) => {
    if (!renderer || !ready) return
    setFinding(what)
    try {
      // Look at the whole original, before crops and edits.
      const area = await findArea(what, renderer.renderPixels(defaultSettings(), 1024))
      if (useStore.getState().activeId !== photo.id) return
      if (!area) return say(what === 'sky' ? 'No sky was found in this photo.' : 'No clear subject was found in this photo.')
      setMaskId(addFound(what, area))
      setTinted(true)
    } catch (error) {
      complain(error)
    } finally {
      setFinding(null)
    }
  }
  const auto = () => {
    if (renderer && ready) edit((s) => ({ ...s, ...autoLight(s, (trial) => renderer.renderPixels(trial, 256)) }), 'Auto light')
  }
  const pickNeutral = (event: MouseEvent<HTMLDivElement>) => {
    if (!renderer || !ready) return
    const box = event.currentTarget.getBoundingClientRect()
    const u = (event.clientX - box.left - frame.x) / frame.width
    const v = (event.clientY - box.top - frame.y) / frame.height
    if (u < 0 || v < 0 || u > 1 || v > 1) return
    edit((s) => ({ ...s, ...neutralize(renderer.sample(s, u, v)) }))
    setPicking(false)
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
        <Tabs label="Looks and history" tabs={[['presets', 'Presets'], ['history', 'History'], ['versions', 'Versions']]} value={leftTab} onChange={setLeftTab} />
        {leftTab === 'presets' ? <PresetList canSave /> : leftTab === 'history' ? <HistoryList /> : <VersionList photo={photo} />}
      </aside>

      <main className="stage">
        <div className="toolbar">
          <button disabled={history.position < 1} onClick={undo}>
            Undo
          </button>
          <button disabled={history.position >= history.steps.length - 1} onClick={redo}>
            Redo
          </button>
          <button aria-pressed={before} title="Press \" onClick={() => setBefore(!before)}>
            Before
          </button>
          <button aria-pressed={clipping} title="Press J. Red has lost highlight detail, blue has lost shadow detail." onClick={() => setClipping(!clipping)}>
            Clipping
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
        <div ref={setArea} className={`canvas-area ${picking ? 'picking' : ''}`} {...(cropping ? {} : picking ? { onClick: pickNeutral } : viewport.handlers)}>
          {!ready && !failure && <p className="empty">Opening {photo.name}…</p>}
          {failure && <p className="empty">{failure}</p>}
          {before && <span className="badge">Before</span>}
          {warp && activeMask?.kind === 'brush' && (
            <PaintLayer
              key={activeMask.id}
              warp={warp}
              frame={frame}
              size={brushRadius(brush.size)}
              erasing={brush.erase}
              onStart={(points, erase) => startStroke(activeMask.id, { points, size: brushRadius(brush.size), softness: brush.softness, erase })}
              onPaint={(points) => growStroke(activeMask.id, points)}
              onEnd={commit}
            />
          )}
          {warp && masking && <MaskOverlay masks={settings.masks} selectedId={maskId} onSelect={setMaskId} warp={warp} frame={frame} />}
          {warp && healing && (
            <>
              <PaintLayer warp={warp} frame={frame} size={brushRadius(healSize)} onStart={setSpotPath} onPaint={setSpotPath} onEnd={addSpot} />
              <HealOverlay
                spots={settings.spots}
                selectedId={spotId}
                onSelect={setSpotId}
                painting={spotPath && { points: spotPath, size: brushRadius(healSize) }}
                warp={warp}
                frame={frame}
              />
            </>
          )}
          {cropping && ready && (
            <CropOverlay
              crop={geometry.crop}
              aspect={aspect}
              frame={frame}
            />
          )}
        </div>
        <div className="toolbar">
          <RatingControls rating={photo.rating} flagged={photo.flag} />
          <span className="push info">{ready ? `${size!.width} × ${size!.height}` : ''}</span>
        </div>
      </main>

      <aside className="right">
        <Histogram image={histogram} settings={settings} />
        <p className="info">{ready ? describe(ready.info) || photo.name : photo.name}</p>
        <div className="tool-tabs" role="tablist" aria-label="Tools">
          {TOOLS.map(([name, label, key]) => (
            <button key={name} role="tab" aria-selected={tool === name} title={`Press ${key}`} onClick={() => choose(name)}>
              <Icon name={name} />
              {label}
            </button>
          ))}
        </div>
        {selected.length > 1 && (
          <div className="together">
            <label>
              <input type="checkbox" checked={together} onChange={(event) => useStore.setState({ together: event.target.checked })} />
              Edit all {selected.length} selected photos together
            </label>
            <p className="hint">{together ? 'Each slider you move is set on all of them. Crop, masks and healing stay on this photo.' : 'Or give them everything this photo has:'}</p>
            {!together && <button onClick={matchSelected}>Match them to this photo</button>}
          </div>
        )}
        <div className="tool-panel">
        {cropping ? (
          <CropPanel geometry={geometry} original={originalAspect} aspect={aspectName} onAspect={setAspectName} onDone={() => choose('edit')} />
        ) : healing ? (
          <HealPanel spots={settings.spots} selectedId={spotId} size={healSize} onSize={setHealSize} />
        ) : masking ? (
          <MaskPanel
            masks={settings.masks}
            selectedId={maskId}
            tinted={tinted}
            onSelect={setMaskId}
            onTint={setTinted}
            brush={brush}
            onBrush={setBrush}
            finding={finding}
            onFind={(what) => void find(what)}
            onAdd={(kind) => {
              if (!ready) return
              setMaskId(addMask(kind, warp!, ready.width, ready.height))
              setTinted(true)
            }}
          />
        ) : (
          <Panels tab={editTab} onTab={setEditTab} settings={settings} picking={picking} lensPanel={<LensPanel settings={settings} found={ready?.lens ?? null} recorded={ready?.info.lens} isRaw={photo.isRaw} />} onPick={() => setPicking(!picking)} onAuto={auto} />
        )}
        </div>
        <div className="panel-foot">
          <button title="Ctrl+Shift+C" onClick={copyLook}>
            Copy
          </button>
          <button title="Ctrl+Shift+V" disabled={!copied} onClick={pasteLook}>
            Paste
          </button>
          <button title="Undo every edit to this photo" onClick={() => edit(defaultSettings, 'Reset photo')}>
            Reset
          </button>
        </div>
      </aside>
      <Filmstrip />
    </div>
  )
}
