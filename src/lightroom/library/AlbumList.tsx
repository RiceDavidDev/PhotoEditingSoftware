import { addAlbum, addToAlbum, deleteAlbum, useStore } from '../store'
import { NameForm } from '../ui/NameForm'

export function AlbumList() {
  const { albums, filter, selected } = useStore()
  const show = (album: string) => useStore.setState({ filter: { ...filter, folder: null, album } })
  return (
    <>
      {albums.length === 0 && <p className="hint">An album gathers photos from any folder. The files stay where they are.</p>}
      {albums.map((album) => (
        <div key={album.id}>
          <div className="row">
            <button className="plain" aria-pressed={filter.album === album.id} onClick={() => show(album.id)}>
              {album.name}
            </button>
            <span className="count">{album.photos.length}</span>
            <button className="plain quiet" aria-label={`Delete album ${album.name}`} title="Deletes the album, not its photos" onClick={() => deleteAlbum(album.id)}>
              Delete
            </button>
          </div>
          {selected.some((id) => !album.photos.includes(id)) && (
            <button className="plain quiet" aria-label={`Add selected photos to ${album.name}`} onClick={() => addToAlbum(album.id)}>
              Add selected
            </button>
          )}
        </div>
      ))}
      <NameForm label="New album name" button="Create" onName={addAlbum} />
      <p className="hint">{selected.length > 0 ? `Starts with the ${selected.length} selected.` : 'Starts empty. Select photos first to put them in.'}</p>
    </>
  )
}
