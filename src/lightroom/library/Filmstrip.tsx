import { memo, useEffect, useMemo, useRef } from 'react'
import type { Photo } from '@shared/types'
import { choose, useStore, visiblePhotos } from '../store'
import { useThumb } from './thumbs'

const Frame = memo(function Frame({ photo, active, selected }: { photo: Photo; active: boolean; selected: boolean }) {
  const { ref, url } = useThumb(photo)
  const element = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (active) element.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [active])
  return (
    <button
      ref={(node) => {
        element.current = node
        ref(node)
      }}
      className="frame"
      aria-current={active}
      aria-pressed={selected}
      aria-label={photo.name}
      title={photo.name}
      onClick={(event) => choose(photo.id, event)}
    >
      {url && url !== 'failed' && <img src={url} alt="" draggable={false} />}
    </button>
  )
})

export function Filmstrip() {
  const { photos, filter, albums, activeId, selected } = useStore()
  const chosen = useMemo(() => new Set(selected), [selected])
  const list = useMemo(() => visiblePhotos(photos, filter), [photos, filter, albums])
  return (
    <nav className="filmstrip" aria-label="Photos">
      {list.map((photo) => (
        <Frame key={photo.id} photo={photo} active={photo.id === activeId} selected={chosen.has(photo.id)} />
      ))}
    </nav>
  )
}
