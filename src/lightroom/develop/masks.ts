import { neutralLook } from '@shared/settings'
import type { DevelopSettings, Findable, Mask, Stroke } from '@shared/types'
import { toSource, type Warp } from '../gpu/geometry'
import { adjust, edit } from '../store'

export const changeMask = (id: string, change: Partial<Mask>): void =>
  adjust((settings) => ({ ...settings, masks: settings.masks.map((mask) => (mask.id === id ? { ...mask, ...change } : mask)) }))

export const removeMask = (id: string): void => edit((settings) => ({ ...settings, masks: settings.masks.filter((mask) => mask.id !== id) }))

/** Starts a stroke on a painted mask. */
export const startStroke = (id: string, stroke: Stroke): void =>
  adjust((settings) => ({
    ...settings,
    masks: settings.masks.map((mask) => (mask.id === id ? { ...mask, strokes: [...(mask.strokes ?? []), stroke] } : mask))
  }))

/** Replaces the points of the newest stroke as it grows. */
export const growStroke = (id: string, points: number[]): void =>
  adjust((settings) => ({
    ...settings,
    masks: settings.masks.map((mask) => {
      const newest = mask.strokes?.at(-1)
      return mask.id === id && newest ? { ...mask, strokes: [...mask.strokes!.slice(0, -1), { ...newest, points }] } : mask
    })
  }))

/** Adds a mask in the middle of what is on screen and returns its id. */
export function addMask(kind: Mask['kind'], warp: Warp, width: number, height: number): string {
  const [x, y] = toSource(warp, 0.5, kind === 'linear' ? 0.1 : 0.5)
  const radius = Math.min(width, height) * 0.25
  const [x2, y2] = kind === 'linear' ? toSource(warp, 0.5, 0.6) : [radius / width, radius / height]
  const mask: Mask = { id: crypto.randomUUID(), kind, x, y, x2, y2, feather: 60, invert: false, look: neutralLook(), ...(kind === 'brush' ? { strokes: [] } : {}) }
  edit((settings: DevelopSettings) => ({ ...settings, masks: [...settings.masks, mask] }))
  return mask.id
}

/** Adds a mask over something the program found. It can be painted on like any other brush mask. */
export function addFound(found: Findable, area: string): string {
  const mask: Mask = { id: crypto.randomUUID(), kind: 'brush', x: 0, y: 0, x2: 0, y2: 0, feather: 0, invert: false, look: neutralLook(), strokes: [], found, area }
  edit((settings) => ({ ...settings, masks: [...settings.masks, mask] }), `Mask the ${found}`)
  return mask.id
}
