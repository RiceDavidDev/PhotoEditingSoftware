import { neutralLook } from '@shared/settings'
import type { Mask, MaskLook } from '@shared/types'
import { MAX_MASKS } from '../gpu/shaders'
import { commit } from '../store'
import { Slider } from '../ui/Slider'
import { changeMask, removeMask } from './masks'

const LOOK: [keyof MaskLook, string][] = [
  ['exposure', 'Exposure'],
  ['contrast', 'Contrast'],
  ['highlights', 'Highlights'],
  ['shadows', 'Shadows'],
  ['temp', 'Temperature'],
  ['tint', 'Tint'],
  ['saturation', 'Saturation'],
  ['clarity', 'Clarity']
]

export interface Brush {
  size: number
  softness: number
  erase: boolean
}

const NAMES = { linear: 'Gradient', radial: 'Circle', brush: 'Brush' }

interface Props {
  masks: Mask[]
  selectedId: string | null
  tinted: boolean
  onSelect: (id: string | null) => void
  onAdd: (kind: Mask['kind']) => void
  onTint: (on: boolean) => void
  brush: Brush
  onBrush: (brush: Brush) => void
}

export function MaskPanel({ masks, selectedId, tinted, onSelect, onAdd, onTint, brush, onBrush }: Props) {
  const mask = masks.find(({ id }) => id === selectedId)
  const full = masks.length >= MAX_MASKS
  return (
    <div className="masks">
      <h2>Masks</h2>
      <div className="row">
        {(['brush', 'linear', 'radial'] as const).map((kind) => (
          <button key={kind} disabled={full} title={`Add a ${NAMES[kind].toLowerCase()} mask`} onClick={() => onAdd(kind)}>
            + {NAMES[kind]}
          </button>
        ))}
      </div>
      {masks.length === 0 && <p className="hint">A mask changes only part of the photo. Paint one with the brush, use a gradient for a sky, or a circle for a face.</p>}
      {masks.map((item, index) => (
        <div key={item.id} className="row">
          <button className="plain" aria-pressed={item.id === selectedId} onClick={() => onSelect(item.id)}>
            {index + 1}. {NAMES[item.kind]}
          </button>
          <button className="plain quiet" aria-label={`Delete mask ${index + 1}`} onClick={() => removeMask(item.id)}>
            Delete
          </button>
        </div>
      ))}
      {mask && (
        <>
          <div className="row mask-options">
            <button aria-pressed={tinted} title="Press O" onClick={() => onTint(!tinted)}>
              Show area
            </button>
            <button
              aria-pressed={mask.invert}
              onClick={() => {
                changeMask(mask.id, { invert: !mask.invert })
                commit()
              }}
            >
              Invert
            </button>
            <button
              onClick={() => {
                changeMask(mask.id, { look: neutralLook() })
                commit()
              }}
            >
              Reset
            </button>
          </div>
          {mask.kind === 'brush' && (
            <div className="brush-options">
              <div className="tabs">
                <button aria-pressed={!brush.erase} onClick={() => onBrush({ ...brush, erase: false })}>
                  Paint
                </button>
                <button aria-pressed={brush.erase} title="Or hold Alt while painting" onClick={() => onBrush({ ...brush, erase: true })}>
                  Erase
                </button>
              </div>
              <Slider label="Brush size" min={1} value={brush.size} onChange={(size) => onBrush({ ...brush, size })} onCommit={() => {}} />
              <Slider label="Softness" min={0} value={brush.softness} onChange={(softness) => onBrush({ ...brush, softness })} onCommit={() => {}} />
              <p className="hint">Paint over the photo, then move the sliders below. Hold Space to move the photo.</p>
            </div>
          )}
          {mask.kind === 'radial' && (
            <Slider label="Feather" min={0} value={mask.feather} onChange={(feather) => changeMask(mask.id, { feather })} onCommit={commit} />
          )}
          {LOOK.map(([key, label]) => (
            <Slider
              key={key}
              label={label}
              value={mask.look[key]}
              {...(key === 'exposure' ? { min: -4, max: 4, step: 0.05 } : {})}
              onChange={(value) => {
                // The red tint would hide the change being made.
                onTint(false)
                changeMask(mask.id, { look: { ...mask.look, [key]: value } })
              }}
              onCommit={commit}
            />
          ))}
        </>
      )}
    </div>
  )
}
