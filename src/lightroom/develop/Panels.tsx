import { useState, type ReactNode } from 'react'
import { MIXER_BANDS, type DevelopSettings, type MixerBand } from '@shared/types'
import { adjust, commit } from '../store'
import { Section } from '../ui/Section'
import { Slider } from '../ui/Slider'
import { Tabs } from '../ui/Tabs'
import { ColorWheel } from './ColorWheel'
import { CurveEditor } from './CurveEditor'

type Basic = { [K in keyof DevelopSettings]: DevelopSettings[K] extends number ? K : never }[keyof DevelopSettings]

const LIGHT: [Basic, string][] = [
  ['contrast', 'Contrast'],
  ['highlights', 'Highlights'],
  ['shadows', 'Shadows'],
  ['whites', 'Whites'],
  ['blacks', 'Blacks']
]
const BAND_COLORS: Record<MixerBand, string> = {
  red: '#d95050',
  orange: '#dc8b3f',
  yellow: '#d3bf45',
  green: '#59a859',
  aqua: '#4bb0b0',
  blue: '#4f7fd6',
  purple: '#8d62cc',
  magenta: '#c757a5'
}
const RANGES = ['shadows', 'midtones', 'highlights', 'global'] as const
const RANGE_NAMES = { shadows: 'Shadows', midtones: 'Midtones', highlights: 'Highlights', global: 'Everywhere' }
const capital = (word: string): string => word[0]!.toUpperCase() + word.slice(1)

const TABS = [
  ['light', 'Light'],
  ['color', 'Color'],
  ['effects', 'Effects'],
  ['detail', 'Detail'],
  ['lens', 'Lens']
] as const
export type EditTab = (typeof TABS)[number][0]

interface Props {
  tab: EditTab
  onTab: (tab: EditTab) => void
  settings: DevelopSettings
  picking: boolean
  lensPanel: ReactNode
  onPick: () => void
  onAuto: () => void
}

export function Panels({ tab, onTab, settings, picking, lensPanel, onPick, onAuto }: Props) {
  const [mixing, setMixing] = useState<'h' | 's' | 'l'>('s')
  const basic = (key: Basic, label: string, extra: { min?: number; max?: number; step?: number; track?: string } = {}) => (
    <Slider key={key} label={label} value={settings[key]} onChange={(value) => adjust((s) => ({ ...s, [key]: value }))} onCommit={commit} {...extra} />
  )
  const grade = (change: Partial<DevelopSettings['grading']>) => adjust((s) => ({ ...s, grading: { ...s.grading, ...change } }))

  const tabs = {
    light: (
      <>
        <div className="section-tools">
          <button onClick={onAuto}>Auto</button>
        </div>
        {basic('exposure', 'Exposure', { min: -5, max: 5, step: 0.05 })}
        {LIGHT.map(([key, label]) => basic(key, label))}
        <h2>Tone curve</h2>
        <CurveEditor curves={settings.curves} />
      </>
    ),
    color: (
      <>
        <div className="section-tools">
          <button aria-pressed={picking} title="Then click something that should be gray or white" onClick={onPick}>
            {picking ? 'Click something gray' : 'Pick white balance'}
          </button>
        </div>
        {basic('temp', 'Temperature', { track: 'linear-gradient(to right, #4a78c8, #8a8a8a, #cda040)' })}
        {basic('tint', 'Tint', { track: 'linear-gradient(to right, #4f9e55, #8a8a8a, #b45aa8)' })}
        {basic('vibrance', 'Vibrance')}
        {basic('saturation', 'Saturation')}
        <Section title="Color mixer" open>
          <div className="tabs">
            {(['h', 's', 'l'] as const).map((key) => (
              <button key={key} aria-pressed={mixing === key} onClick={() => setMixing(key)}>
                {{ h: 'Hue', s: 'Saturation', l: 'Luminance' }[key]}
              </button>
            ))}
          </div>
          {MIXER_BANDS.map((band) => (
            <Slider
              key={band}
              label={capital(band)}
              value={settings.mixer[band][mixing]}
              track={`linear-gradient(to right, #444, ${BAND_COLORS[band]})`}
              onChange={(value) => adjust((s) => ({ ...s, mixer: { ...s.mixer, [band]: { ...s.mixer[band], [mixing]: value } } }))}
              onCommit={commit}
            />
          ))}
        </Section>
        <Section title="Color grading" open>
          <div className="wheels">
            {RANGES.map((range) => (
              <ColorWheel key={range} name={RANGE_NAMES[range]} value={settings.grading[range]} onChange={(wheel) => grade({ [range]: wheel })} onCommit={commit} />
            ))}
          </div>
          <Slider label="Blending" min={0} value={settings.grading.blending} onChange={(blending) => grade({ blending })} onCommit={commit} />
          <Slider label="Balance" value={settings.grading.balance} onChange={(balance) => grade({ balance })} onCommit={commit} />
        </Section>
      </>
    ),
    effects: (
      <>
        {basic('texture', 'Texture')}
        {basic('clarity', 'Clarity')}
        {basic('dehaze', 'Dehaze')}
        {basic('vignette', 'Vignette')}
        {basic('grain', 'Film grain', { min: 0 })}
        {basic('grainSize', 'Grain size', { min: 0 })}
      </>
    ),
    detail: (
      <>
        {basic('denoise', 'Reduce grain', { min: 0 })}
        {basic('denoiseColor', 'Reduce color noise', { min: 0 })}
        {basic('sharpen', 'Sharpening', { min: 0 })}
        <p className="hint">Zoom to 100% to judge these.</p>
      </>
    ),
    lens: lensPanel
  }
  return (
    <>
      <Tabs label="Kinds of edit" tabs={TABS} value={tab} onChange={onTab} />
      {tabs[tab]}
    </>
  )
}
