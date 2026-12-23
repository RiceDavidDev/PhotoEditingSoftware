import { useMemo } from 'react'
import { activePhoto, addKeywords, removeKeyword, useStore } from '../store'
import { NameForm } from '../ui/NameForm'

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** Beside the grid: facts about the photo, and keywords for everything selected. */
export function InfoPanel() {
  const { photos, selected } = useStore()
  const active = useStore(activePhoto)
  const all = useMemo(() => [...new Set(photos.flatMap(({ keywords = [] }) => keywords))].sort((a, b) => a.localeCompare(b)), [photos])
  const chosen = useMemo(() => {
    const ids = new Set(selected)
    return photos.filter(({ id }) => ids.has(id))
  }, [photos, selected])
  const keywords = [...new Set(chosen.flatMap((photo) => photo.keywords ?? []))]
  if (chosen.length === 0) {
    return (
      <aside className="right">
        <p className="hint">Select a photo to see its details and keywords.</p>
      </aside>
    )
  }
  return (
    <aside className="right">
      <h2>{chosen.length === 1 ? 'Details' : `${chosen.length} photos`}</h2>
      {chosen.length === 1 && active && (
        <div className="facts">
          <span>{active.name}</span>
          <span className="info">{active.version ? `Version ${active.version}` : active.isRaw ? 'RAW file' : 'Image file'}</span>
          <span className="info">{when.format(active.modified)}</span>
          <span className="info">{active.path.slice(0, -active.name.length - 1)}</span>
        </div>
      )}
      <h2>Keywords</h2>
      <div className="keywords">
        {keywords.map((word) => {
          const count = chosen.filter((photo) => photo.keywords?.includes(word)).length
          return (
            <button key={word} title="Click to remove" aria-label={`Remove keyword ${word}`} onClick={() => removeKeyword(word)}>
              {word}
              {count < chosen.length && <span className="count"> {count}</span>} ×
            </button>
          )
        })}
      </div>
      <NameForm
        label="Add keywords"
        button="Add"
        list="known-keywords"
        onName={(typed) =>
          addKeywords(
            typed
              .split(/[,;]/)
              .map((word) => word.trim())
              .filter(Boolean)
          )
        }
      />
      <datalist id="known-keywords">
        {all.map((word) => (
          <option key={word} value={word} />
        ))}
      </datalist>
      <p className="hint">Put commas between several. They are added to every selected photo, and to exported files.</p>
    </aside>
  )
}
