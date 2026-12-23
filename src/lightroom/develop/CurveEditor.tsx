import { useRef, useState, type PointerEvent } from 'react'
import type { CurvePoint, DevelopSettings } from '@shared/types'
import { curveFunction } from '../gpu/curve'
import { adjust, commit, edit } from '../store'

type Channel = keyof DevelopSettings['curves']
const CHANNELS: { id: Channel; name: string; color: string }[] = [
  { id: 'rgb', name: 'All', color: '#ddd' },
  { id: 'r', name: 'Red', color: '#e46a6a' },
  { id: 'g', name: 'Green', color: '#67bd67' },
  { id: 'b', name: 'Blue', color: '#6b97ee' }
]
const SIZE = 256
const clamp = (v: number): number => Math.min(1, Math.max(0, v))

/** Click to add a point, drag to bend, double-click a point to remove it. */
export function CurveEditor({ curves }: { curves: DevelopSettings['curves'] }) {
  const [channel, setChannel] = useState<Channel>('rgb')
  const dragging = useRef<number | null>(null)
  const points = curves[channel]
  const color = CHANNELS.find(({ id }) => id === channel)!.color
  const curve = curveFunction(points)
  const path = Array.from({ length: 65 }, (_, i) => `${i ? 'L' : 'M'}${(i / 64) * SIZE},${(1 - clamp(curve(i / 64))) * SIZE}`).join('')

  const replace = (next: CurvePoint[]) => (settings: DevelopSettings): DevelopSettings => ({
    ...settings,
    curves: { ...settings.curves, [channel]: next }
  })
  const locate = (event: PointerEvent<SVGSVGElement>): CurvePoint => {
    const box = event.currentTarget.getBoundingClientRect()
    return { x: clamp((event.clientX - box.left) / box.width), y: clamp(1 - (event.clientY - box.top) / box.height) }
  }

  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    const at = locate(event)
    const near = points.findIndex((point) => Math.hypot(point.x - at.x, point.y - at.y) < 0.05)
    if (near >= 0) {
      dragging.current = near
      return
    }
    // An x that is already taken would make a vertical step.
    if (points.some((point) => Math.abs(point.x - at.x) < 0.02)) return
    const next = [...points, at].sort((a, b) => a.x - b.x)
    dragging.current = next.indexOf(at)
    adjust(replace(next))
  }
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const index = dragging.current
    if (index === null) return
    const at = locate(event)
    const low = index > 0 ? points[index - 1]!.x + 0.01 : 0
    const high = index < points.length - 1 ? points[index + 1]!.x - 0.01 : 1
    adjust(replace(points.map((point, i) => (i === index ? { x: Math.min(high, Math.max(low, at.x)), y: at.y } : point))))
  }
  const onPointerUp = () => {
    dragging.current = null
    commit()
  }
  const reset = [{ x: 0, y: 0 }, { x: 1, y: 1 }]

  return (
    <div className="curve">
      <div className="tabs">
        {CHANNELS.map(({ id, name }) => (
          <button key={id} aria-pressed={id === channel} onClick={() => setChannel(id)}>
            {name}
          </button>
        ))}
        <button className="push" onClick={() => edit(replace(reset))}>
          Reset
        </button>
      </div>
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-label="Tone curve" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
        <path className="guide" d="M64,0V256M128,0V256M192,0V256M0,64H256M0,128H256M0,192H256M0,256L256,0" />
        <path className="line" d={path} stroke={color} />
        {points.map((point, i) => (
          <circle
            key={i}
            cx={point.x * SIZE}
            cy={(1 - point.y) * SIZE}
            r={5}
            fill={color}
            onDoubleClick={() => points.length > 2 && edit(replace(points.filter((_, other) => other !== i)))}
          />
        ))}
      </svg>
    </div>
  )
}
