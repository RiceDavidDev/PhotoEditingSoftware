import { neutralLook } from '@shared/settings'
import type { Findable, Mask, MaskLook } from '@shared/types'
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

const FOUND = { subject: 'Subject', sky: 'Sky' }
const NAMES = { linear: 'Gradient', radial: 'Circle', brush: 'Brush' }

interface Props {
  masks: Mask[]
  selectedId: string | null
  tinted: boolean
  onSelect: (id: string | null) => void
  onAdd: (kind: Mask['kind']) => void
  /** What is being looked for right now. */
  finding: Findable | null
  onFind: (what: Findable) => void
  onTint: (on: boolean) => void
  brush: Brush
  onBrush: (brush: Brush) => void
}

export function MaskPanel({ masks, selectedId, tinted, onSelect, onAdd, finding, onFind, onTint, brush, onBrush }: Props) {
  const mask = masks.find(({ id }) => id === selectedId)
  const full = masks.length >= MAX_MASKS
  return (
    <div className="masks">
      <h2>Masks</h2>
      <div className="choices two">
        {(['subject', 'sky'] as const).map((what) => (
          <button key={what} disabled={full || finding !== null} title={`Find the ${what} and mask it`} onClick={() => onFind(what)}>
            {finding === what ? 'Looking…' : `Select ${what}`}
          </button>
        ))}
      </div>
      <div className="choices">
        {(['brush', 'linear', 'radial'] as const).map((kind) => (
          <button key={kind} disabled={full} title={`Add a ${NAMES[kind].toLowerCase()} mask`} onClick={() => onAdd(kind)}>
            {NAMES[kind]}
          </button>
        ))}
      </div>
      {masks.length === 0 && <p className="hint">A mask changes only part of the photo. Let the program find the subject or sky, or draw a mask yourself.</p>}
      {masks.map((item, index) => (
        <div key={item.id} className="row">
          <button className="plain" aria-pressed={item.id === selectedId} onClick={() => onSelect(item.id)}>
            {index + 1}. {item.found ? FOUND[item.found] : NAMES[item.kind]}{item.invert && ', inverted'}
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
              <p className="hint">
                {mask.found ? 'Paint to add to the mask, or erase from it. Invert it to edit everything else.' : 'Paint over the photo, then move the sliders below.'} Hold Space to move the photo.
              </p>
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
