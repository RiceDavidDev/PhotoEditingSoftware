import { describe, expect, it } from 'vitest'
import { defaultSettings } from '../../src/shared/settings'
import { addStep, describeChange, repeatChange, resume } from '../../src/lightroom/history'

const step = (label: string, exposure: number) => ({ label, at: 0, settings: { ...defaultSettings(), exposure } })

describe('editing photos together', () => {
  it('repeats only what changed, and leaves crop and masks alone', () => {
    const before = defaultSettings()
    const after = { ...before, exposure: 1, mixer: { ...before.mixer, red: { h: 0, s: 40, l: 0 } }, geometry: { ...before.geometry, straighten: 5 } }
    const other = { ...defaultSettings(), contrast: 30, mixer: { ...before.mixer, blue: { h: 9, s: 0, l: 0 }, red: { h: 7, s: 0, l: 0 } } }
    const result = repeatChange(other, before, after)
    expect(result.exposure).toBe(1)
    expect(result.contrast).toBe(30)
    expect(result.mixer.blue.h).toBe(9)
    expect(result.mixer.red).toEqual({ h: 7, s: 40, l: 0 })
    expect(result.geometry.straighten).toBe(0)
  })
})

describe('history', () => {
  it('drops undone steps when a new edit is made', () => {
    const next = addStep([step('a', 0), step('b', 1), step('c', 2)], 1, step('d', 3))
    expect(next.steps.map(({ label }) => label)).toEqual(['a', 'b', 'd'])
    expect(next.position).toBe(2)
  })
  it('notices edits made while the photo was closed', () => {
    const saved = { steps: [step('a', 0), step('b', 1)], position: 1 }
    expect(resume(saved, { ...defaultSettings(), exposure: 1 })).toBe(saved)
    expect(resume(saved, { ...defaultSettings(), exposure: 2 }).steps).toHaveLength(3)
  })
  it('names changes', () => {
    const plain = defaultSettings()
    expect(describeChange(plain, { ...plain, exposure: 0.5 })).toBe('Exposure +0.50')
    expect(describeChange(plain, { ...plain, geometry: { ...plain.geometry, straighten: 2 } })).toBe('Straighten')
    expect(describeChange(plain, { ...plain, exposure: 0.5, contrast: 3 })).toBe('Several settings')
  })
})
