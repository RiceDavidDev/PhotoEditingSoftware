import type { Photo } from '@shared/types'
import { useThumb } from '../library/thumbs'
import { addVersion, complain, open, removeVersion, useStore } from '../store'

function Version({ photo, active }: { photo: Photo; active: boolean }) {
  const { ref, url } = useThumb(photo)
  const name = photo.version ? `Version ${photo.version}` : 'Original version'
  return (
    <div className="row">
      <button
        ref={ref}
        className="plain version"
        aria-pressed={active}
        onClick={() => {
          useStore.setState({ selected: [photo.id] })
          open(photo.id)
        }}
      >
        {url && url !== 'failed' ? <img src={url} alt="" draggable={false} /> : <span />}
        {name}
      </button>
      {photo.version && (
        <button className="plain quiet" aria-label={`Delete ${name}`} onClick={() => void removeVersion(photo.id).catch(complain)}>
          ×
        </button>
      )}
    </div>
  )
}

/** Different edits of the same file, such as one in color and one in black and white. */
export function VersionList({ photo }: { photo: Photo }) {
  const photos = useStore((state) => state.photos)
  return (
    <div className="versions">
      <p className="hint">Keep several edits of one photo, such as color and black and white. The file isn’t copied.</p>
      {photos
        .filter(({ path }) => path === photo.path)
        .map((other) => (
          <Version key={other.id} photo={other} active={other.id === photo.id} />
        ))}
      <button onClick={() => void addVersion().catch(complain)}>New version</button>
    </div>
  )
}
