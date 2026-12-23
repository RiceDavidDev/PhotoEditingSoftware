import { useState } from 'react'

interface Props {
  label: string
  value: number
  onChange: (value: number) => void
  onCommit: () => void
  min?: number
  max?: number
  step?: number
  /** CSS background for the track, to show what the slider does. */
  track?: string
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/** Drag, use the arrow keys, type a number, or double-click the name to reset. */
export function Slider({ label, value, onChange, onCommit, min = -100, max = 100, step = 1, track }: Props) {
  const [typed, setTyped] = useState<string | null>(null)
  const place = (v: number): number => ((v - min) / (max - min)) * 100
  const from = Math.min(place(value), place(clamp(0, min, max)))
  const to = Math.max(place(value), place(clamp(0, min, max)))
  const finishTyping = () => {
    const number = Number(typed)
    if (typed !== null && typed.trim() !== '' && Number.isFinite(number)) {
      onChange(clamp(number, min, max))
      onCommit()
    }
    setTyped(null)
  }
  return (
    <div className="slider">
      <span
        className="slider-label"
        title="Double-click to reset"
        onDoubleClick={() => {
          onChange(0)
          onCommit()
        }}
      >
        {label}
      </span>
      <input
        className="slider-number"
        aria-label={`${label} value`}
        value={typed ?? (step < 1 ? value.toFixed(2) : String(Math.round(value)))}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={finishTyping}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
      />
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ '--track': track ?? `linear-gradient(to right, var(--line) ${from}%, var(--fill) ${from}% ${to}%, var(--line) ${to}%)` } as React.CSSProperties}
        onChange={(event) => onChange(Number(event.target.value))}
        onPointerUp={onCommit}
        onKeyUp={onCommit}
        onBlur={onCommit}
      />
    </div>
  )
}
