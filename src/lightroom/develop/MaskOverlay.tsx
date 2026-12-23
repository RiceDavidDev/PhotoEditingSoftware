import { useRef, type PointerEvent } from 'react'
import type { Mask } from '@shared/types'
import { fromSource, toSource, type Warp } from '../gpu/geometry'
import { commit } from '../store'
import { changeMask } from './masks'

interface Props {
  masks: Mask[]
  selectedId: string | null
  onSelect: (id: string) => void
  warp: Warp
  /** Where the photo sits, in CSS pixels. */
  frame: { x: number; y: number; width: number; height: number }
}

type Point = [number, number]
type Handle = 'move' | 'start' | 'end' | 'width' | 'height'

/** Outlines and handles for the masks, drawn over the photo. */
export function MaskOverlay({ masks, selectedId, onSelect, warp, frame }: Props) {
  const svg = useRef<SVGSVGElement>(null)
  const drag = useRef<{ handle: Handle; mask: Mask; from: Point } | null>(null)

  const toScreen = ([x, y]: Point): Point => {
    const [u, v] = fromSource(warp, x, y)
    return [frame.x + u * frame.width, frame.y + v * frame.height]
  }
  const locate = (event: PointerEvent): Point => {
    const box = svg.current!.getBoundingClientRect()
    return toSource(warp, (event.clientX - box.left - frame.x) / frame.width, (event.clientY - box.top - frame.y) / frame.height)
  }
  const line = (points: Point[]): string => points.map((point, i) => `${i ? 'L' : 'M'}${toScreen(point).map((v) => v.toFixed(1)).join(',')}`).join('')

  const begin = (handle: Handle, mask: Mask) => (event: PointerEvent) => {
    event.stopPropagation()
    svg.current!.setPointerCapture(event.pointerId)
    onSelect(mask.id)
    drag.current = { handle, mask, from: locate(event) }
  }
  const move = (event: PointerEvent) => {
    if (!drag.current) return
    const { handle, mask, from } = drag.current
    const [x, y] = locate(event)
    const [dx, dy] = [x - from[0], y - from[1]]
    if (handle === 'move') {
      const shifted = { x: mask.x + dx, y: mask.y + dy }
      changeMask(mask.id, mask.kind === 'linear' ? { ...shifted, x2: mask.x2 + dx, y2: mask.y2 + dy } : shifted)
    } else if (handle === 'start') changeMask(mask.id, { x, y })
    else if (handle === 'end') changeMask(mask.id, { x2: x, y2: y })
    else if (handle === 'width') changeMask(mask.id, { x2: Math.max(0.01, Math.abs(x - mask.x)) })
    else changeMask(mask.id, { y2: Math.max(0.01, Math.abs(y - mask.y)) })
  }
  const end = () => {
    if (!drag.current) return
    drag.current = null
    commit()
  }

  const outline = (mask: Mask): string => {
    if (mask.kind === 'radial') {
      return line(
        Array.from({ length: 65 }, (_, i): Point => {
          const angle = (i / 64) * Math.PI * 2
          return [mask.x + Math.cos(angle) * mask.x2, mask.y + Math.sin(angle) * mask.y2]
        })
      )
    }
    // Lines across the gradient, square to its direction in real pixels.
    const [w, h] = warp.shape
    const dx = (mask.x2 - mask.x) * w
    const dy = (mask.y2 - mask.y) * h
    const size = Math.hypot(dx, dy) || 1
    const across: Point = [((-dy / size) * 0.35) / w, ((dx / size) * 0.35) / h]
    return [0, 0.5, 1]
      .map((t): string => {
        const center: Point = [mask.x + (mask.x2 - mask.x) * t, mask.y + (mask.y2 - mask.y) * t]
        return line([
          [center[0] - across[0], center[1] - across[1]],
          [center[0] + across[0], center[1] + across[1]]
        ])
      })
      .join('')
  }
  const handles = (mask: Mask): [Handle, Point][] =>
    mask.kind === 'radial'
      ? [
          ['width', [mask.x + mask.x2, mask.y]],
          ['height', [mask.x, mask.y + mask.y2]],
          ['move', [mask.x, mask.y]]
        ]
      : [
          ['start', [mask.x, mask.y]],
          ['end', [mask.x2, mask.y2]],
          ['move', [(mask.x + mask.x2) / 2, (mask.y + mask.y2) / 2]]
        ]

  return (
    <svg ref={svg} className="mask-overlay" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
      {masks.map((mask) => {
        if (mask.kind === 'brush') return null // a painted shape has no handles
        const selected = mask.id === selectedId
        return (
          <g key={mask.id} className={selected ? 'selected' : ''}>
            {selected && <path className="halo" d={outline(mask)} />}
            {selected && <path d={outline(mask)} />}
            {handles(mask)
              .filter(([handle]) => selected || handle === 'move')
              .map(([handle, point]) => {
                const [cx, cy] = toScreen(point)
                return <circle key={handle} className={handle} cx={cx} cy={cy} r={handle === 'move' ? 8 : 6} onPointerDown={begin(handle, mask)} />
              })}
          </g>
        )
      })}
    </svg>
  )
}
