import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { Photo } from '@shared/types'
import { useStore } from '../store'
import { encodeImage, makeThumb } from '../image/render'

/** Thumbnail pictures by photo id. "failed" marks a file that couldn't be read. */
const useThumbs = create<{ urls: Record<string, string> }>(() => ({ urls: {} }))
const wanted = new Map<string, Photo>()
let running = 0

function put(id: string, jpeg: Uint8Array<ArrayBuffer> | null): void {
  const { urls } = useThumbs.getState()
  const old = urls[id]
  if (old?.startsWith('blob:')) URL.revokeObjectURL(old)
  useThumbs.setState({ urls: { ...urls, [id]: jpeg ? URL.createObjectURL(new Blob([jpeg], { type: 'image/jpeg' })) : 'failed' } })
}

export function forgetThumb(id: string): void {
  const { [id]: _gone, ...urls } = useThumbs.getState().urls
  useThumbs.setState({ urls })
}

async function build(photo: Photo): Promise<void> {
  const jpeg = await makeThumb(photo)
  put(photo.id, jpeg)
  await window.api.library.writeThumb(photo.id, jpeg)
}

/** Works through the visible photos a few at a time, newest request first. */
function pump(): void {
  while (running < 3 && wanted.size > 0) {
    const photo = [...wanted.values()].at(-1)!
    wanted.delete(photo.id)
    running++
    void (async () => {
      const saved = await window.api.library.readThumb(photo.id)
      if (saved) put(photo.id, saved)
      else await build(photo)
    })()
      .catch(() => put(photo.id, null))
      .finally(() => {
        running--
        pump()
      })
  }
}

/** Redraws the thumbnail after an edit. Pass pixels if they are already rendered. */
export async function refreshThumb(photo: Photo, pixels?: ImageData): Promise<void> {
  if (!pixels) return build(photo).catch(() => put(photo.id, null))
  const jpeg = await encodeImage(pixels, 'image/jpeg', 0.85)
  put(photo.id, jpeg)
  await window.api.library.writeThumb(photo.id, jpeg)
}

const stale = new Set<string>()
let redrawTimer: ReturnType<typeof setTimeout> | undefined
let redrawing = false
/** Redraws thumbnails once editing pauses, so dragging a slider doesn't redraw 50 photos each time. */
export function redrawLater(ids: string[]): void {
  for (const id of ids) stale.add(id)
  clearTimeout(redrawTimer)
  redrawTimer = setTimeout(() => void redrawStale(), 1200)
}
async function redrawStale(): Promise<void> {
  if (redrawing) return
  redrawing = true
  while (stale.size > 0) {
    const [id] = stale
    stale.delete(id!)
    const photo = useStore.getState().photos.find((other) => other.id === id)
    if (photo) await refreshThumb(photo).catch(() => {})
  }
  redrawing = false
}

/** Loads the thumbnail once the element scrolls near the screen. */
export function useThumb(photo: Photo): { ref: (element: HTMLElement | null) => void; url: string | undefined } {
  const [element, ref] = useState<HTMLElement | null>(null)
  const url = useThumbs((state) => state.urls[photo.id])
  useEffect(() => {
    if (!element || url) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          wanted.set(photo.id, photo)
          pump()
        } else wanted.delete(photo.id)
      },
      { rootMargin: '300px' }
    )
    observer.observe(element)
    return () => {
      observer.disconnect()
      wanted.delete(photo.id)
    }
  }, [element, url, photo])
  return { ref, url }
}
