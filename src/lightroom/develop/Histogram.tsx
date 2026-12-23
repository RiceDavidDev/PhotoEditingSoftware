import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { DevelopSettings } from '@shared/types'
import { adjust, commit, edit } from '../store'

const HEIGHT = 90

type Tone = 'blacks' | 'shadows' | 'exposure' | 'highlights' | 'whites'

/**
 * The graph runs from black on the left to white on the right. Each stretch of
 * it belongs to the slider that moves those tones. "range" is how far the
 * slider travels when dragged across the full width.
 */
const TONES: { id: Tone; name: string; about: string; from: number; to: number; limit: number; range: number }[] = [
  { id: 'blacks', name: 'Blacks', about: 'The very darkest areas', from: 0, to: 0.14, limit: 100, range: 200 },
  { id: 'shadows', name: 'Shadows', about: 'Dark areas that still show detail', from: 0.14, to: 0.34, limit: 100, range: 200 },
  { id: 'exposure', name: 'Exposure', about: 'The brightness of the whole photo', from: 0.34, to: 0.64, limit: 5, range: 5 },
  { id: 'highlights', name: 'Highlights', about: 'Bright areas, such as skies', from: 0.64, to: 0.86, limit: 100, range: 200 },
  { id: 'whites', name: 'Whites', about: 'The very brightest areas', from: 0.86, to: 1, limit: 100, range: 200 }
]

/** The slider value after dragging by a fraction of the graph's width. */
export function dragTone(id: Tone, start: number, distance: number): number {
  const { limit, range } = TONES.find((tone) => tone.id === id)!
  const value = Math.min(limit, Math.max(-limit, start + distance * range))
  return id === 'exposure' ? Math.round(value * 20) / 20 : Math.round(value)
}

const signed = (value: number, digits: number): string => `${value > 0 ? '+' : ''}${value.toFixed(digits)}`

interface Props {
  image: ImageData | null
  settings: DevelopSettings
}

/**
 * How many pixels there are at each brightness, for red, green and blue. Drag
 * any part of it left to darken those tones or right to brighten them.
 */
export function Histogram({ image, settings }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ id: Tone; x: number; value: number } | null>(null)
  const [active, setActive] = useState<Tone | null>(null)
  const tone = TONES.find(({ id }) => id === active)

  useEffect(() => {
    const context = ref.current!.getContext('2d')!
    context.clearRect(0, 0, 256, HEIGHT)
    if (!image) return
    const counts = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)]
    for (let i = 0; i < image.data.length; i += 4) {
      for (let c = 0; c < 3; c++) counts[c]![image.data[i + c]!]!++
    }
    // Pure black and white often spike, so they don't set the scale.
    const peak = Math.max(1, ...counts.map((channel) => Math.max(...channel.subarray(2, 254))))
    context.globalCompositeOperation = 'lighter'
    ;['#a33', '#3a3', '#36b'].forEach((color, c) => {
      context.fillStyle = color
      context.beginPath()
      context.moveTo(0, HEIGHT)
      counts[c]!.forEach((count, x) => context.lineTo(x, HEIGHT - Math.min(1, Math.sqrt(count / peak)) * (HEIGHT - 4)))
      context.lineTo(255, HEIGHT)
      context.fill()
    })
    context.globalCompositeOperation = 'source-over'
  }, [image])

  const toneAt = (event: PointerEvent<HTMLDivElement>): Tone => {
    const box = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - box.left) / box.width
    return (TONES.find(({ to }) => x < to) ?? TONES.at(-1)!).id
  }
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!image || event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const id = toneAt(event)
    drag.current = { id, x: event.clientX, value: settings[id] }
    setActive(id)
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current
    if (!start) return setActive(image ? toneAt(event) : null)
    const distance = (event.clientX - start.x) / event.currentTarget.clientWidth
    adjust((current) => ({ ...current, [start.id]: dragTone(start.id, start.value, distance) }))
  }
  const finish = () => {
    drag.current = null
    commit()
  }

  return (
    <div className="histogram">
      <div className="histogram-title">
        <h2>Histogram</h2>
        {tone && (
          <output>
            {tone.name} {signed(settings[tone.id], tone.id === 'exposure' ? 2 : 0)}
          </output>
        )}
      </div>
      <div
        className="histogram-graph"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finish}
        onPointerCancel={finish}
        onPointerLeave={() => !drag.current && setActive(null)}
        onDoubleClick={() => tone && edit((current) => ({ ...current, [tone.id]: 0 }))}
      >
        <canvas ref={ref} width={256} height={HEIGHT} aria-label="Histogram. The Light sliders below make the same changes as dragging it." />
        <div className="histogram-parts" aria-hidden>
          {TONES.map(({ id, name, from, to }) => (
            <span key={id} className={id === active ? 'active' : ''} style={{ width: `${(to - from) * 100}%` }}>
              {name}
            </span>
          ))}
        </div>
      </div>
      <p className="info">{tone ? tone.about : 'Drag a part left to darken it, right to brighten'}</p>
    </div>
  )
}
