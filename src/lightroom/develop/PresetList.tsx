import { useState } from 'react'
import { applyLook, deletePreset, savePreset, useStore } from '../store'
import { BUILTIN_PRESETS } from './builtinPresets'

export function PresetList({ canSave = false }: { canSave?: boolean }) {
  const presets = useStore((state) => state.presets)
  const [name, setName] = useState('')
  return (
    <div className="presets">
      {[...BUILTIN_PRESETS, ...presets].map((preset) => (
        <div key={preset.id} className="row">
          <button className="plain" onClick={() => applyLook(preset.settings, `Preset: ${preset.name}`)}>
            {preset.name}
          </button>
          {!preset.id.startsWith('builtin-') && (
            <button className="plain quiet" aria-label={`Delete preset ${preset.name}`} onClick={() => deletePreset(preset.id)}>
              Delete
            </button>
          )}
        </div>
      ))}
      {canSave && (
        <form
          className="row"
          onSubmit={(event) => {
            event.preventDefault()
            if (!name.trim()) return
            savePreset(name.trim())
            setName('')
          }}
        >
          <input value={name} placeholder="Name this look" aria-label="Preset name" onChange={(event) => setName(event.target.value)} />
          <button disabled={!name.trim()}>Save</button>
        </form>
      )}
    </div>
  )
}
