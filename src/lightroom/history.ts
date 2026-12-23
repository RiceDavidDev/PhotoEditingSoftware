import { sameSettings } from '@shared/settings'
import { MIXER_BANDS, type DevelopSettings, type Step } from '@shared/types'

export const MAX_STEPS = 200

type Plain = Record<string, unknown>
const isPlain = (value: unknown): value is Plain => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What only fits one picture. Editing photos together leaves these alone. */
const OWN: (keyof DevelopSettings)[] = ['geometry', 'masks', 'spots']

function carry(target: unknown, before: unknown, after: unknown): unknown {
  if (before === after) return target
  if (isPlain(target) && isPlain(before) && isPlain(after)) {
    return Object.fromEntries(Object.keys({ ...target, ...after }).map((key) => [key, carry(target[key], before[key], after[key])]))
  }
  return JSON.stringify(before) === JSON.stringify(after) ? target : after
}

/** Repeats a change on another photo: only the sliders that moved, set to the same values. */
export function repeatChange(target: DevelopSettings, before: DevelopSettings, after: DevelopSettings): DevelopSettings {
  const result = carry(target, before, after) as DevelopSettings
  // Each photo keeps its own lens; only turning the correction on or off carries over.
  result.lens = { ...result.lens, name: target.lens.name }
  return { ...result, ...Object.fromEntries(OWN.map((key) => [key, target[key]])) }
}

/** Adds a step, dropping any that were undone. */
export function addStep(steps: Step[], position: number, step: Step): { steps: Step[]; position: number } {
  const kept = [...steps.slice(0, position + 1), step].slice(-MAX_STEPS)
  return { steps: kept, position: kept.length - 1 }
}

/**
 * Joins saved steps with the photo as it is now. The two differ if the photo was
 * changed while it wasn't open, by a preset for example.
 */
export function resume(saved: { steps: Step[]; position: number } | null, now: DevelopSettings): { steps: Step[]; position: number } {
  const at = saved?.steps[saved.position]
  if (!saved || !at) return { steps: [{ label: 'Start', at: Date.now(), settings: now }], position: 0 }
  if (sameSettings(at.settings, now)) return saved
  return addStep(saved.steps, saved.position, { label: 'Changed with other photos', at: Date.now(), settings: now })
}

const NAMES: Partial<Record<keyof DevelopSettings, string>> = {
  temp: 'Temperature',
  denoise: 'Reduce grain',
  denoiseColor: 'Reduce color noise',
  sharpen: 'Sharpening',
  grain: 'Film grain',
  grainSize: 'Grain size'
}
const GEOMETRY = { rotate: 'Rotate', flip: 'Flip', straighten: 'Straighten', distortion: 'Distortion', vertical: 'Vertical', horizontal: 'Horizontal', crop: 'Crop' }
const capital = (word: string): string => word[0]!.toUpperCase() + word.slice(1)
const differs = (a: unknown, b: unknown): boolean => JSON.stringify(a) !== JSON.stringify(b)

function describeList(what: string, before: { id: string }[], after: { id: string }[]): string {
  if (after.length > before.length) return `Add ${what}`
  if (after.length < before.length) return `Remove ${what}`
  return `Change ${what}`
}

/** A few words for a change, such as "Exposure +0.50". */
export function describeChange(before: DevelopSettings, after: DevelopSettings): string {
  const changed = (Object.keys(after) as (keyof DevelopSettings)[]).filter((key) => differs(before[key], after[key]))
  if (changed.length !== 1) return changed.length === 2 && changed.includes('temp') && changed.includes('tint') ? 'White balance' : 'Several settings'
  const key = changed[0]!
  const value = after[key]
  if (typeof value === 'number') return `${NAMES[key] ?? capital(key)} ${value > 0 ? '+' : ''}${key === 'exposure' ? value.toFixed(2) : Math.round(value)}`
  if (key === 'masks') return describeList('mask', before.masks, after.masks)
  if (key === 'spots') return describeList('healed spot', before.spots, after.spots)
  if (key === 'lens') return 'Lens correction'
  if (key === 'curves') return 'Tone curve'
  if (key === 'grading') return 'Color grading'
  if (key === 'mixer') {
    const bands = MIXER_BANDS.filter((band) => differs(before.mixer[band], after.mixer[band]))
    return bands.length === 1 ? `Color mixer, ${bands[0]}` : 'Color mixer'
  }
  if (key === 'geometry') {
    const parts = (Object.keys(GEOMETRY) as (keyof typeof GEOMETRY)[]).filter((part) => differs(before.geometry[part], after.geometry[part]))
    return parts.includes('rotate') ? 'Rotate' : parts.includes('flip') ? 'Flip' : parts.length === 1 ? GEOMETRY[parts[0]!] : 'Crop and perspective'
  }
  return capital(key)
}
