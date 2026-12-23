import { memo, useEffect, useMemo, useRef } from 'react'
import type { Photo } from '@shared/types'
import { open, useStore, visiblePhotos } from '../store'
import { useThumb } from './thumbs'

const Frame = memo(function Frame({ photo, active }: { photo: Photo; active: boolean }) {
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
      aria-label={photo.name}
      title={photo.name}
      onClick={() => {
        useStore.setState({ selected: [photo.id] })
        open(photo.id)
      }}
    >
      {url && url !== 'failed' && <img src={url} alt="" draggable={false} />}
    </button>
  )
})

export function Filmstrip() {
  const { photos, filter, activeId } = useStore()
  const list = useMemo(() => visiblePhotos(photos, filter), [photos, filter])
  return (
    <nav className="filmstrip" aria-label="Photos">
      {list.map((photo) => (
        <Frame key={photo.id} photo={photo} active={photo.id === activeId} />
      ))}
    </nav>
  )
}
