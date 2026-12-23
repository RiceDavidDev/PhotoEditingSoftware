import { type KeyboardEvent, type PointerEvent } from 'react'
import type { Wheel } from '@shared/types'
import { Slider } from '../ui/Slider'

interface Props {
  name: string
  value: Wheel
  onChange: (wheel: Wheel) => void
  onCommit: () => void
}

/** Angle picks the hue, distance from the center picks how strong it is. */
export function ColorWheel({ name, value, onChange, onCommit }: Props) {
  const radians = (value.hue * Math.PI) / 180
  const x = 50 + Math.cos(radians) * value.sat * 0.5
  const y = 50 - Math.sin(radians) * value.sat * 0.5

  const pick = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const box = event.currentTarget.getBoundingClientRect()
    const dx = (event.clientX - box.left) / box.width - 0.5
    const dy = 0.5 - (event.clientY - box.top) / box.height
    const hue = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360
    onChange({ ...value, hue: Math.round(hue), sat: Math.round(Math.min(1, Math.hypot(dx, dy) * 2) * 100) })
  }
  const nudge = (event: KeyboardEvent) => {
    const change = { ArrowLeft: [-3, 0], ArrowRight: [3, 0], ArrowUp: [0, 2], ArrowDown: [0, -2] }[event.key]
    if (!change) return
    event.preventDefault()
    event.stopPropagation()
    onChange({ ...value, hue: (value.hue + change[0]! + 360) % 360, sat: Math.min(100, Math.max(0, value.sat + change[1]!)) })
  }

  return (
    <div className="wheel">
      <span
        className="slider-label"
        title="Double-click to reset"
        onDoubleClick={() => {
          onChange({ hue: 0, sat: 0, lum: 0 })
          onCommit()
        }}
      >
        {name}
      </span>
      <div
        className="wheel-disc"
        role="slider"
        tabIndex={0}
        aria-label={`${name} color. Left and right change hue, up and down change strength.`}
        aria-valuenow={value.sat}
        aria-valuetext={`Hue ${value.hue}, strength ${value.sat}`}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          pick(event)
        }}
        onPointerMove={pick}
        onPointerUp={onCommit}
        onKeyDown={nudge}
        onKeyUp={onCommit}
      >
        <i style={{ left: `${x}%`, top: `${y}%` }} />
      </div>
      <Slider label="Light" value={value.lum} onChange={(lum) => onChange({ ...value, lum })} onCommit={onCommit} />
    </div>
  )
}
