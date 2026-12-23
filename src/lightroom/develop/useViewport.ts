import { useCallback, useLayoutEffect, useState, type PointerEvent, type WheelEvent } from 'react'
import type { Viewport } from '../gpu/renderer'

interface Size {
  width: number
  height: number
}

/** null means "fit to window". Otherwise screen pixels per photo pixel, and the photo point at the center. */
type Zoom = { scale: number; cx: number; cy: number } | null

const MARGIN = 24

/** Works out where the photo sits in the window, and handles zooming and panning. */
export function useViewport(area: HTMLElement | null, photo: Size | null, photoId: string | null) {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  const [zoom, setZoom] = useState<Zoom>(null)
  const [shownId, setShownId] = useState(photoId)
  if (shownId !== photoId) {
    setShownId(photoId)
    setZoom(null)
  }
  const ratio = window.devicePixelRatio

  useLayoutEffect(() => {
    if (!area) return
    const observer = new ResizeObserver(() => setSize({ width: area.clientWidth, height: area.clientHeight }))
    observer.observe(area)
    return () => observer.disconnect()
  }, [area])

  const canvas = { width: Math.max(1, Math.round(size.width * ratio)), height: Math.max(1, Math.round(size.height * ratio)) }
  const margin = MARGIN * ratio
  const fitScale = photo
    ? Math.min(1, (canvas.width - margin * 2) / photo.width, (canvas.height - margin * 2) / photo.height)
    : 1
  const scale = Math.max(0.01, zoom?.scale ?? fitScale)
  const width = (photo?.width ?? 1) * scale
  const height = (photo?.height ?? 1) * scale
  const view: Viewport = {
    x: Math.round(canvas.width / 2 - (zoom?.cx ?? 0.5) * width),
    y: Math.round(canvas.height / 2 - (zoom?.cy ?? 0.5) * height),
    width,
    height
  }

  /** Changes the scale while keeping the point under the cursor still. */
  const zoomAt = useCallback(
    (next: number, clientX: number, clientY: number) => {
      if (!area) return
      if (next <= fitScale) return setZoom(null)
      const box = area.getBoundingClientRect()
      const px = (clientX - box.left) * ratio
      const py = (clientY - box.top) * ratio
      const s = Math.min(8, next)
      const u = (px - view.x) / view.width
      const v = (py - view.y) / view.height
      const grow = s / scale
      setZoom({
        scale: s,
        cx: u - (px - canvas.width / 2) / (view.width * grow),
        cy: v - (py - canvas.height / 2) / (view.height * grow)
      })
    },
    [area, fitScale, ratio, scale, view.x, view.y, view.width, view.height, canvas.width, canvas.height]
  )

  return {
    canvas,
    view,
    ratio,
    scale,
    fitted: zoom === null,
    fit: () => setZoom(null),
    actualSize: () => setZoom({ scale: 1, cx: 0.5, cy: 0.5 }),
    handlers: {
      onWheel: (event: WheelEvent) => zoomAt(scale * Math.exp(-event.deltaY * 0.0015), event.clientX, event.clientY),
      onDoubleClick: (event: { clientX: number; clientY: number }) =>
        zoom ? setZoom(null) : zoomAt(Math.max(1, fitScale * 2), event.clientX, event.clientY),
      onPointerDown: (event: PointerEvent) => event.currentTarget.setPointerCapture(event.pointerId),
      onPointerMove: (event: PointerEvent) => {
        if (!zoom || !event.currentTarget.hasPointerCapture(event.pointerId)) return
        const clamp = (value: number) => Math.min(1, Math.max(0, value))
        setZoom({
          scale: zoom.scale,
          cx: clamp(zoom.cx - (event.movementX * ratio) / view.width),
          cy: clamp(zoom.cy - (event.movementY * ratio) / view.height)
        })
      }
    }
  }
}
