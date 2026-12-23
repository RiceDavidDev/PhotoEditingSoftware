import { memo, useMemo, useState, type MouseEvent } from 'react'
import { isDefault } from '@shared/settings'
import type { Photo } from '@shared/types'
import { PresetList } from '../develop/PresetList'
import { addFolder, clearFiles, complain, copyLook, ONE_BY_ONE, open, pasteLook, removeFolder, useStore, visiblePhotos, type Filter } from '../store'
import { RatingControls } from '../ui/Rating'
import { useThumb } from './thumbs'

const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

const Tile = memo(function Tile({ photo, selected, onPick }: { photo: Photo; selected: boolean; onPick: (id: string, event: MouseEvent) => void }) {
  const { ref, url } = useThumb(photo)
  return (
    <button
      ref={ref}
      className={`tile ${photo.flag ?? ''}`}
      aria-pressed={selected}
      title={photo.path}
      onClick={(event) => onPick(photo.id, event)}
      onDoubleClick={() => open(photo.id, 'develop')}
    >
      <span className="tile-image">
        {url === 'failed' ? <em>Can’t read this file</em> : url ? <img src={url} alt="" draggable={false} /> : null}
      </span>
      <span className="tile-name">
        {photo.name}
        {!isDefault(photo.settings) && <small>Edited</small>}
      </span>
      <span className="tile-stars">
        {'★'.repeat(photo.rating)}
        {photo.flag && <small>{photo.flag === 'pick' ? 'Pick' : 'Reject'}</small>}
      </span>
    </button>
  )
})

export function LibraryView() {
  const { folders, files, photos, filter, selected, activeId, copied, ready } = useStore()
  const [size, setSize] = useState(190)
  const list = useMemo(() => visiblePhotos(photos, filter), [photos, filter])
  const chosen = useMemo(() => new Set(selected), [selected])
  const setFilter = (change: Partial<Filter>) => useStore.setState({ filter: { ...filter, ...change } })

  const pick = useMemo(
    () => (id: string, event: MouseEvent) => {
      const state = useStore.getState()
      const ids = visiblePhotos(state.photos, state.filter).map((photo) => photo.id)
      const from = state.activeId ? ids.indexOf(state.activeId) : -1
      if (event.shiftKey && from >= 0) {
        const to = ids.indexOf(id)
        useStore.setState({ selected: ids.slice(Math.min(from, to), Math.max(from, to) + 1) })
      } else if (event.ctrlKey || event.metaKey) {
        const on = state.selected.includes(id)
        useStore.setState({ selected: on ? state.selected.filter((other) => other !== id) : [...state.selected, id] })
        if (!on) open(id)
      } else {
        useStore.setState({ selected: [id] })
        open(id)
      }
    },
    []
  )
  const active = photos.find((photo) => photo.id === activeId)

  if (!ready) return <p className="empty">Loading your library…</p>
  if (folders.length === 0 && files.length === 0) {
    return (
      <div className="empty">
        <h1>Drop photos or a folder here to begin</h1>
        <p>Your files stay where they are and are never changed. JPEG, PNG, WebP, AVIF and most camera RAW files work.</p>
        <button className="primary" onClick={() => void addFolder().catch(complain)}>
          Add folder
        </button>
      </div>
    )
  }
  return (
    <div className="library">
      <aside className="left">
        <h2>Folders</h2>
        <div className="row">
          <button className="plain" aria-pressed={!filter.folder} onClick={() => setFilter({ folder: null })}>
            All photos
          </button>
          <span className="count">{photos.length}</span>
        </div>
        {folders.map((folder) => (
          <div key={folder} className="row">
            <button className="plain" title={folder} aria-pressed={filter.folder === folder} onClick={() => setFilter({ folder })}>
              {baseName(folder)}
            </button>
            <button className="plain quiet" title="Take this folder out of the library. The files stay." onClick={() => void removeFolder(folder).catch(complain)}>
              Remove
            </button>
          </div>
        ))}
        {files.length > 0 && (
          <div className="row">
            <button className="plain" aria-pressed={filter.folder === ONE_BY_ONE} onClick={() => setFilter({ folder: ONE_BY_ONE })}>
              Single photos
            </button>
            <button className="plain quiet" title="Take these photos out of the library. The files stay." onClick={() => void clearFiles().catch(complain)}>
              Remove
            </button>
          </div>
        )}
        <button onClick={() => void addFolder().catch(complain)}>Add folder</button>
        <PresetList />
        <p className="hint">Presets apply to every selected photo.</p>
      </aside>
      <main>
        <div className="toolbar">
          <label>
            Rating{' '}
            <select value={filter.minRating} onChange={(event) => setFilter({ minRating: Number(event.target.value) })}>
              <option value={0}>Any</option>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n === 5 ? '5 stars' : `${n} or more`}
                </option>
              ))}
            </select>
          </label>
          <label>
            Flag{' '}
            <select value={filter.flag} onChange={(event) => setFilter({ flag: event.target.value as Filter['flag'] })}>
              <option value="all">Any</option>
              <option value="pick">Picks</option>
              <option value="reject">Rejects</option>
              <option value="unflagged">Unflagged</option>
            </select>
          </label>
          <span className="push" />
          <label className="size">
            Size <input type="range" aria-label="Thumbnail size" min={120} max={360} value={size} onChange={(event) => setSize(Number(event.target.value))} />
          </label>
        </div>
        <div className="grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${size}px, 1fr))` }}>
          {list.map((photo) => (
            <Tile key={photo.id} photo={photo} selected={chosen.has(photo.id)} onPick={pick} />
          ))}
          {list.length === 0 && <p className="empty">{photos.length ? 'No photos match this filter.' : 'No photos were found in these folders.'}</p>}
        </div>
        <div className="toolbar">
          <span>{selected.length} selected</span>
          {active && selected.length > 0 && <RatingControls rating={active.rating} flagged={active.flag} />}
          <span className="push" />
          <button disabled={!active} onClick={copyLook}>
            Copy settings
          </button>
          <button disabled={!copied || !selected.length} onClick={pasteLook}>
            Paste settings
          </button>
          <button className="primary" disabled={!active || !selected.length} onClick={() => open(activeId!, 'develop')}>
            Develop
          </button>
        </div>
      </main>
    </div>
  )
}
