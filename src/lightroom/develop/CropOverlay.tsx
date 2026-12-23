import { useRef, type PointerEvent } from 'react'
import type { CropRect } from '@shared/types'
import { adjust, commit } from '../store'

interface Props {
  crop: CropRect
  /** Where the uncropped photo sits, in CSS pixels. */
  frame: { x: number; y: number; width: number; height: number }
  /** Width divided by height, or null for a free shape. */
  aspect: number | null
}

const HANDLES = ['nw', 'ne', 'sw', 'se'] as const
type Handle = (typeof HANDLES)[number] | 'move'
const MIN = 0.03
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/** Resizes from one corner while the opposite corner stays put. */
export function resizeCrop(start: CropRect, handle: Handle, dx: number, dy: number, fractionAspect: number | null): CropRect {
  if (handle === 'move') {
    return { ...start, x: clamp(start.x + dx, 0, 1 - start.w), y: clamp(start.y + dy, 0, 1 - start.h) }
  }
  const west = handle.endsWith('w')
  const north = handle.startsWith('n')
  const right = start.x + start.w
  const bottom = start.y + start.h
  const maxW = west ? right : 1 - start.x
  const maxH = north ? bottom : 1 - start.y
  let w = clamp(start.w + (west ? -dx : dx), MIN, maxW)
  let h = clamp(start.h + (north ? -dy : dy), MIN, maxH)
  if (fractionAspect) {
    w = Math.min(w, maxH * fractionAspect)
    h = w / fractionAspect
  }
  return { x: west ? right - w : start.x, y: north ? bottom - h : start.y, w, h }
}

export function CropOverlay({ crop, frame, aspect }: Props) {
  const drag = useRef<{ handle: Handle; x: number; y: number; crop: CropRect } | null>(null)

  const begin = (handle: Handle) => (event: PointerEvent) => {
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { handle, x: event.clientX, y: event.clientY, crop }
  }
  const move = (event: PointerEvent) => {
    const start = drag.current
    if (!start) return
    const next = resizeCrop(
      start.crop,
      start.handle,
      (event.clientX - start.x) / frame.width,
      (event.clientY - start.y) / frame.height,
      aspect && (aspect * frame.height) / frame.width
    )
    adjust((settings) => ({ ...settings, geometry: { ...settings.geometry, crop: next } }))
  }
  const end = () => {
    drag.current = null
    commit()
  }

  return (
    <div className="crop-frame" style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }}>
      <div
        className="crop-box"
        style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }}
        onPointerDown={begin('move')}
        onPointerMove={move}
        onPointerUp={end}
      >
        {HANDLES.map((handle) => (
          <div key={handle} className={`crop-handle ${handle}`} onPointerDown={begin(handle)} />
        ))}
      </div>
    </div>
  )
}
