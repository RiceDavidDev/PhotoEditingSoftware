import { useRef, type PointerEvent } from 'react'
import type { Spot } from '@shared/types'
import { fromSource, toSource, type Warp } from '../gpu/geometry'
import { outline, pairs, thin, type Point } from '../gpu/paths'
import { adjust, commit } from '../store'

interface Props {
  spots: Spot[]
  selectedId: string | null
  onSelect: (id: string) => void
  /** The stroke being painted right now, if any. */
  painting: { points: number[]; size: number } | null
  warp: Warp
  frame: { x: number; y: number; width: number; height: number }
}

/** Marks healed spots. The selected one shows where its clean area was copied from. */
export function HealOverlay({ spots, selectedId, onSelect, painting, warp, frame }: Props) {
  const svg = useRef<SVGSVGElement>(null)
  const drag = useRef<{ spot: Spot; from: Point } | null>(null)
  const toScreen = ([x, y]: Point): Point => {
    const [u, v] = fromSource(warp, x, y)
    return [frame.x + u * frame.width, frame.y + v * frame.height]
  }
  const locate = (event: PointerEvent): Point => {
    const box = svg.current!.getBoundingClientRect()
    return toSource(warp, (event.clientX - box.left - frame.x) / frame.width, (event.clientY - box.top - frame.y) / frame.height)
  }
  const middle = (points: number[]): Point => {
    const path = pairs(points)
    return path[path.length >> 1]!
  }
  const dots = (points: number[], size: number, dx = 0, dy = 0) =>
    thin(outline(thin(pairs(points), 24), size / 1.08, warp.shape), 90).map(([x, y], i) => {
      const [cx, cy] = toScreen([x + dx, y + dy])
      return <circle key={i} className="edge" cx={cx} cy={cy} r={1.3} />
    })

  const move = (event: PointerEvent) => {
    if (!drag.current) return
    const { spot, from } = drag.current
    const [x, y] = locate(event)
    const change = { dx: spot.dx + x - from[0], dy: spot.dy + y - from[1] }
    adjust((settings) => ({ ...settings, spots: settings.spots.map((other) => (other.id === spot.id ? { ...other, ...change } : other)) }))
  }
  const end = () => {
    if (!drag.current) return
    drag.current = null
    commit()
  }

  return (
    <svg ref={svg} className="mask-overlay" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      {painting && dots(painting.points, painting.size)}
      {spots.map((spot) => {
        const at = middle(spot.points)
        const [x, y] = toScreen(at)
        const [sx, sy] = toScreen([at[0] + spot.dx, at[1] + spot.dy])
        const selected = spot.id === selectedId
        return (
          <g key={spot.id} className={selected ? 'selected' : ''}>
            {selected && (
              <>
                <path className="halo" d={`M${x},${y}L${sx},${sy}`} />
                <path d={`M${x},${y}L${sx},${sy}`} />
                {dots(spot.points, spot.size)}
                {dots(spot.points, spot.size, spot.dx, spot.dy)}
                <circle
                  className="start"
                  cx={sx}
                  cy={sy}
                  r={7}
                  onPointerDown={(event) => {
                    event.stopPropagation()
                    svg.current!.setPointerCapture(event.pointerId)
                    drag.current = { spot, from: locate(event) }
                  }}
                />
              </>
            )}
            <circle
              className="move"
              cx={x}
              cy={y}
              r={5}
              onPointerDown={(event) => {
                event.stopPropagation()
                onSelect(spot.id)
              }}
            />
          </g>
        )
      })}
    </svg>
  )
}
