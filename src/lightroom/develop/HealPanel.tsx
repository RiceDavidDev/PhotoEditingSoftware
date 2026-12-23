import type { Spot } from '@shared/types'
import { edit } from '../store'
import { Slider } from '../ui/Slider'

interface Props {
  spots: Spot[]
  selectedId: string | null
  size: number
  onSize: (size: number) => void
}

export const removeSpot = (id: string): void => edit((settings) => ({ ...settings, spots: settings.spots.filter((spot) => spot.id !== id) }))

export function HealPanel({ spots, selectedId, size, onSize }: Props) {
  return (
    <div className="masks">
      <h2>Heal</h2>
      <Slider label="Size" min={1} value={size} onChange={onSize} onCommit={() => {}} />
      <p className="hint">Click a spot, or paint over a longer mark. Make the brush a little bigger than the mark. A clean area nearby is chosen for you.</p>
      {spots.length > 0 && (
        <>
          <p className="hint">
            {spots.length} healed. Click a dot to select it, then drag the second circle to copy from somewhere else.
          </p>
          <div className="row">
            <button disabled={!spots.some(({ id }) => id === selectedId)} title="Press Delete" onClick={() => removeSpot(selectedId!)}>
              Remove selected
            </button>
            <button onClick={() => edit((settings) => ({ ...settings, spots: [] }))}>Remove all</button>
          </div>
        </>
      )}
    </div>
  )
}
