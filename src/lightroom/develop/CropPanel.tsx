import { defaultSettings } from '@shared/settings'
import type { DevelopSettings } from '@shared/types'
import { mirror, turnCrop } from '../gpu/geometry'
import { adjust, commit, edit } from '../store'
import { Slider } from '../ui/Slider'

type Geometry = DevelopSettings['geometry']

export const ASPECTS: [string, (original: number) => number | null][] = [
  ['Free', () => null],
  ['Original', (original) => original],
  ['1 : 1', () => 1],
  ['4 : 5', () => 4 / 5],
  ['3 : 2', () => 3 / 2],
  ['16 : 9', () => 16 / 9]
]

interface Props {
  geometry: Geometry
  /** Width divided by height, before cropping. */
  original: number
  aspect: string
  onAspect: (name: string) => void
  onDone: () => void
}

export function CropPanel({ geometry, original, aspect, onAspect, onDone }: Props) {
  const change = (part: Partial<Geometry>) => edit((s) => ({ ...s, geometry: { ...s.geometry, ...part } }))
  const slider = (key: 'straighten' | 'vertical' | 'horizontal', label: string, extra = {}) => (
    <Slider label={label} value={geometry[key]} onChange={(value) => adjust((s) => ({ ...s, geometry: { ...s.geometry, [key]: value } }))} onCommit={commit} {...extra} />
  )
  const choose = (name: string, shape: number | null) => {
    onAspect(name)
    if (!shape) return
    const w = Math.min(1, shape / original)
    const h = Math.min(1, original / shape)
    change({ crop: { x: (1 - w) / 2, y: (1 - h) / 2, w, h } })
  }
  return (
    <>
      <h2>Shape</h2>
      <div className="choices">
        {ASPECTS.map(([name, shape]) => (
          <button key={name} aria-pressed={aspect === name} onClick={() => choose(name, shape(original))}>
            {name}
          </button>
        ))}
      </div>
      <h2>Rotate</h2>
      {slider('straighten', 'Straighten', { min: -45, max: 45, step: 0.1 })}
      <div className="choices two">
        <button onClick={() => change(turnCrop(geometry))}>Rotate right</button>
        <button aria-pressed={geometry.flip} onClick={() => change(mirror(geometry))}>
          Flip
        </button>
      </div>
      <h2>Perspective</h2>
      {slider('vertical', 'Vertical')}
      {slider('horizontal', 'Horizontal')}
      <div className="choices two actions-row">
        <button onClick={() => change({ ...defaultSettings().geometry, distortion: geometry.distortion })}>Reset crop</button>
        <button className="primary" onClick={onDone}>
          Done
        </button>
      </div>
    </>
  )
}
