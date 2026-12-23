import { memo, useMemo, useState } from 'react'
import { isDefault } from '@shared/settings'
import type { Photo } from '@shared/types'
import { PresetList } from '../develop/PresetList'
import { addFolder, choose, clearFiles, complain, copyLook, ONE_BY_ONE, open, pasteLook, removeFolder, takeFromAlbum, useStore, visiblePhotos, type Filter } from '../store'
import { RatingControls } from '../ui/Rating'
import { Tabs } from '../ui/Tabs'
import { AlbumList } from './AlbumList'
import { InfoPanel } from './InfoPanel'
import { useThumb } from './thumbs'

const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

const Tile = memo(function Tile({ photo, selected }: { photo: Photo; selected: boolean }) {
  const { ref, url } = useThumb(photo)
  return (
    <button
      ref={ref}
      className={`tile ${photo.flag ?? ''}`}
      aria-pressed={selected}
      title={photo.path}
      onClick={(event) => choose(photo.id, event)}
      onDoubleClick={() => open(photo.id, 'develop')}
    >
      <span className="tile-image">
        {url === 'failed' ? <em>Can’t read this file</em> : url ? <img src={url} alt="" draggable={false} /> : null}
      </span>
      <span className="tile-name">
        {photo.name}
        {photo.version && <small>v{photo.version}</small>}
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
  const { folders, files, photos, albums, filter, selected, activeId, copied, ready } = useStore()
  const [tab, setTab] = useState<'folders' | 'albums' | 'presets'>('folders')
  const [size, setSize] = useState(190)
  const list = useMemo(() => visiblePhotos(photos, filter), [photos, filter, albums])
  const chosen = useMemo(() => new Set(selected), [selected])
  const setFilter = (change: Partial<Filter>) => useStore.setState({ filter: { ...filter, ...change } })

  const active = photos.find((photo) => photo.id === activeId)

  if (!ready) return <p className="empty">Loading your library…</p>
  if (folders.length === 0 && files.length === 0) {
    return (
      <div className="empty">
        <h1>Drop photos or a folder here to begin</h1>
        <p>Your files stay where they are and are never changed. JPEG, PNG, TIFF, HEIC, WebP, AVIF and most camera RAW files work.</p>
        <button className="primary" onClick={() => void addFolder().catch(complain)}>
          Add folder
        </button>
      </div>
    )
  }
  return (
    <div className="library">
      <aside className="left">
        <Tabs label="Library" tabs={[['folders', 'Folders'], ['albums', 'Albums'], ['presets', 'Presets']]} value={tab} onChange={setTab} />
        {tab === 'albums' && <AlbumList />}
        {tab === 'presets' && (
          <>
            <PresetList />
            <p className="hint">Presets apply to every selected photo.</p>
          </>
        )}
        {tab === 'folders' && (
          <>
            <div className="row">
              <button className="plain" aria-pressed={!filter.folder && !filter.album} onClick={() => setFilter({ folder: null, album: null })}>
                All photos
              </button>
              <span className="count">{photos.length}</span>
            </div>
            {folders.map((folder) => (
              <div key={folder} className="row">
                <button className="plain" title={folder} aria-pressed={filter.folder === folder} onClick={() => setFilter({ folder, album: null })}>
                  {baseName(folder)}
                </button>
                <button className="plain quiet" title="Take this folder out of the library. The files stay." onClick={() => void removeFolder(folder).catch(complain)}>
                  Remove
                </button>
              </div>
            ))}
            {files.length > 0 && (
              <div className="row">
                <button className="plain" aria-pressed={filter.folder === ONE_BY_ONE} onClick={() => setFilter({ folder: ONE_BY_ONE, album: null })}>
                  Single photos
                </button>
                <button className="plain quiet" title="Take these photos out of the library. The files stay." onClick={() => void clearFiles().catch(complain)}>
                  Remove
                </button>
              </div>
            )}
            <button onClick={() => void addFolder().catch(complain)}>Add folder</button>
          </>
        )}
      </aside>
      <main>
        <div className="toolbar">
          <input type="search" className="search" aria-label="Search" placeholder="Search names, folders and keywords" value={filter.search} onChange={(event) => setFilter({ search: event.target.value })} />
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
            <Tile key={photo.id} photo={photo} selected={chosen.has(photo.id)} />
          ))}
          {list.length === 0 && <p className="empty">{photos.length ? filter.album && !filter.search ? 'This album is empty. Select photos, then use “Add selected” beside the album.' : 'No photos match this filter.' : 'No photos were found in these folders.'}</p>}
        </div>
        <div className="toolbar">
          <span>{selected.length} selected</span>
          {active && selected.length > 0 && <RatingControls rating={active.rating} flagged={active.flag} />}
          <span className="push" />
          {filter.album && (
            <button disabled={!selected.length} onClick={() => takeFromAlbum(filter.album!)}>
              Remove from album
            </button>
          )}
          {selected.length > 1 && (
            <>
              <button disabled={selected.length > 9} title={selected.length > 9 ? 'HDR takes up to 9 photos.' : 'Merge light and dark photos of the same view'} onClick={() => useStore.setState({ merging: 'hdr' })}>
                Merge to HDR
              </button>
              <button disabled={selected.length > 24} title={selected.length > 24 ? 'A panorama takes up to 24 photos.' : 'Join photos that overlap'} onClick={() => useStore.setState({ merging: 'panorama' })}>
                Make panorama
              </button>
            </>
          )}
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
      <InfoPanel />
    </div>
  )
}
