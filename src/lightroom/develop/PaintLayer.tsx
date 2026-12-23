import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { fromSource, toSource, type Warp } from '../gpu/geometry'

interface Props {
  warp: Warp
  /** Where the photo sits, in CSS pixels. */
  frame: { x: number; y: number; width: number; height: number }
  /** Brush radius, as a fraction of half the photo's diagonal. */
  size: number
  erasing?: boolean
  onStart: (points: number[], erase: boolean) => void
  /** Gets the whole stroke so far, each time it grows. */
  onPaint: (points: number[]) => void
  onEnd: () => void
}

/** Turns dragging over the photo into brush strokes. Hold Space to move the photo instead. */
export function PaintLayer({ warp, frame, size, erasing = false, onStart, onPaint, onEnd }: Props) {
  const layer = useRef<HTMLDivElement>(null)
  const points = useRef<number[] | null>(null)
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  const [space, setSpace] = useState(false)
  const [alt, setAlt] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Alt') {
        // On Windows, Alt alone would move the focus to the window's menu.
        event.preventDefault()
        setAlt(event.type === 'keydown')
      }
      const typing = event.target instanceof HTMLInputElement && event.target.type !== 'range'
      if (event.key === ' ' && !typing) {
        event.preventDefault()
        setSpace(event.type === 'keydown')
      }
    }
    const letGo = () => {
      setSpace(false)
      setAlt(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    window.addEventListener('blur', letGo)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
      window.removeEventListener('blur', letGo)
    }
  }, [])

  const locate = (event: { clientX: number; clientY: number }): [number, number] => {
    const box = layer.current!.getBoundingClientRect()
    const at = toSource(warp, (event.clientX - box.left - frame.x) / frame.width, (event.clientY - box.top - frame.y) / frame.height)
    return [Number(at[0].toFixed(5)), Number(at[1].toFixed(5))]
  }
  const begin = (event: PointerEvent) => {
    if (event.button !== 0 || space) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    points.current = locate(event)
    onStart(points.current, erasing !== event.altKey)
  }
  const move = (event: PointerEvent) => {
    const box = layer.current!.getBoundingClientRect()
    setCursor({ x: event.clientX - box.left, y: event.clientY - box.top })
    if (!points.current) return
    event.stopPropagation()
    let grown = points.current
    // Fast moves arrive as one event holding several positions.
    const steps = event.nativeEvent.getCoalescedEvents()
    for (const step of steps.length > 0 ? steps : [event]) {
      const [x, y] = locate(step)
      const [lastX, lastY] = grown.slice(-2) as [number, number]
      // Points closer together than this would not change the stroke's shape.
      if (Math.hypot((x - lastX) * warp.shape[0], (y - lastY) * warp.shape[1]) > size * 0.15) grown = [...grown, x, y]
    }
    if (grown === points.current) return
    points.current = grown
    onPaint(grown)
  }
  const end = () => {
    if (!points.current) return
    points.current = null
    onEnd()
  }

  // How big the brush looks here, given the zoom and any lens correction.
  let radius = 0
  if (cursor) {
    const [x, y] = toSource(warp, (cursor.x - frame.x) / frame.width, (cursor.y - frame.y) / frame.height)
    const [u, v] = fromSource(warp, x, y)
    const [u2, v2] = fromSource(warp, x + size / warp.shape[0], y)
    radius = Math.hypot((u2 - u) * frame.width, (v2 - v) * frame.height)
  }
  return (
    <div
      ref={layer}
      className="paint-layer"
      style={{ cursor: space ? 'grab' : 'none' }}
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onPointerLeave={() => setCursor(null)}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      {cursor && !space && (
        <svg>
          <circle className="halo" cx={cursor.x} cy={cursor.y} r={radius} />
          <circle cx={cursor.x} cy={cursor.y} r={radius} strokeDasharray={erasing !== alt ? '4 3' : undefined} />
        </svg>
      )}
    </div>
  )
}
