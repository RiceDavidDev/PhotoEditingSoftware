import { useEffect, useState } from 'react'
import type { DevelopSettings } from '@shared/types'
import { loadLenses } from '../lens/data'
import { lensName, type Lens } from '../lens/lens'
import { adjust, commit, complain, edit } from '../store'
import { Slider } from '../ui/Slider'

interface Props {
  settings: DevelopSettings
  /** The lens this photo was taken with, if the program knows it. */
  found: Lens | null
  /** What the camera wrote down about the lens. */
  recorded: string | undefined
  isRaw: boolean
}

export function LensPanel({ settings: { lens, geometry }, found, recorded, isRaw }: Props) {
  const [names, setNames] = useState<string[]>([])
  const [typed, setTyped] = useState(lens.name)
  useEffect(() => setTyped(lens.name), [lens.name])
  useEffect(() => {
    loadLenses().then(({ lenses }) => setNames([...new Set(lenses.map(lensName))].sort()), complain)
  }, [])
  const change = (part: Partial<DevelopSettings['lens']>, label: string) => edit((s) => ({ ...s, lens: { ...s.lens, ...part } }), label)
  const inUse = lens.name || (found && lensName(found))
  return (
    <>
      <label className="check">
        <input type="checkbox" checked={lens.on} onChange={(event) => change({ on: event.target.checked }, event.target.checked ? 'Lens correction on' : 'Lens correction off')} />
        Correct this lens automatically
      </label>
      <p className="hint">
        {inUse ? `Using ${inUse}.` : recorded ? `${recorded} isn’t in the lens list.` : 'This photo doesn’t say which lens was used.'}{' '}
        {!inUse && 'Choose it below.'}
        {inUse && !isRaw && ' Many cameras already correct their JPEGs, so check that this helps.'}
      </p>
      <label className="field">
        Choose a lens yourself
        <input
          list="lens-names"
          value={typed}
          placeholder={found ? 'Found automatically' : 'Type a lens name'}
          onChange={(event) => {
            const name = event.target.value
            setTyped(name)
            if (name === '' || names.includes(name)) change({ name, on: lens.on || name !== '' }, 'Choose lens')
          }}
          onBlur={() => setTyped(lens.name)}
        />
      </label>
      <datalist id="lens-names">
        {names.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <h2>By hand</h2>
      <Slider
        label="Distortion"
        value={geometry.distortion}
        onChange={(distortion) => adjust((s) => ({ ...s, geometry: { ...s.geometry, distortion } }))}
        onCommit={commit}
      />
      <p className="hint">Straightens lines that bend near the edges. Vertical and Horizontal are under Crop.</p>
    </>
  )
}
