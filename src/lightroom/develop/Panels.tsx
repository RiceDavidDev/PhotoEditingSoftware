import { useState } from 'react'
import { MIXER_BANDS, type DevelopSettings, type MixerBand } from '@shared/types'
import { adjust, commit } from '../store'
import { Section } from '../ui/Section'
import { Slider } from '../ui/Slider'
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

interface Props {
  settings: DevelopSettings
  picking: boolean
  onPick: () => void
  onAuto: () => void
}

export function Panels({ settings, picking, onPick, onAuto }: Props) {
  const [mixing, setMixing] = useState<'h' | 's' | 'l'>('s')
  const basic = (key: Basic, label: string, extra: { min?: number; max?: number; step?: number; track?: string } = {}) => (
    <Slider key={key} label={label} value={settings[key]} onChange={(value) => adjust((s) => ({ ...s, [key]: value }))} onCommit={commit} {...extra} />
  )
  const geometry = (key: 'distortion' | 'vertical' | 'horizontal', label: string) => (
    <Slider label={label} value={settings.geometry[key]} onChange={(value) => adjust((s) => ({ ...s, geometry: { ...s.geometry, [key]: value } }))} onCommit={commit} />
  )
  const grade = (change: Partial<DevelopSettings['grading']>) => adjust((s) => ({ ...s, grading: { ...s.grading, ...change } }))

  return (
    <>
      <Section title="Light" open>
        <div className="section-tools">
          <button onClick={onAuto}>Auto</button>
        </div>
        {basic('exposure', 'Exposure', { min: -5, max: 5, step: 0.05 })}
        {LIGHT.map(([key, label]) => basic(key, label))}
      </Section>
      <Section title="Color" open>
        <div className="section-tools">
          <button aria-pressed={picking} title="Then click something that should be gray or white" onClick={onPick}>
            {picking ? 'Click something gray' : 'Pick white balance'}
          </button>
        </div>
        {basic('temp', 'Temperature', { track: 'linear-gradient(to right, #4a78c8, #8a8a8a, #cda040)' })}
        {basic('tint', 'Tint', { track: 'linear-gradient(to right, #4f9e55, #8a8a8a, #b45aa8)' })}
        {basic('vibrance', 'Vibrance')}
        {basic('saturation', 'Saturation')}
      </Section>
      <Section title="Tone curve" open>
        <CurveEditor curves={settings.curves} />
      </Section>
      <Section title="Color mixer">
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
      <Section title="Color grading">
        <div className="wheels">
          {RANGES.map((range) => (
            <ColorWheel key={range} name={RANGE_NAMES[range]} value={settings.grading[range]} onChange={(wheel) => grade({ [range]: wheel })} onCommit={commit} />
          ))}
        </div>
        <Slider label="Blending" min={0} value={settings.grading.blending} onChange={(blending) => grade({ blending })} onCommit={commit} />
        <Slider label="Balance" value={settings.grading.balance} onChange={(balance) => grade({ balance })} onCommit={commit} />
      </Section>
      <Section title="Noise and sharpening">
        {basic('denoise', 'Reduce grain', { min: 0 })}
        {basic('denoiseColor', 'Reduce color noise', { min: 0 })}
        {basic('sharpen', 'Sharpening', { min: 0 })}
        <p className="hint">Zoom to 100% to judge these.</p>
      </Section>
      <Section title="Effects">
        {basic('texture', 'Texture')}
        {basic('clarity', 'Clarity')}
        {basic('dehaze', 'Dehaze')}
        {basic('vignette', 'Vignette')}
        {basic('grain', 'Film grain', { min: 0 })}
        {basic('grainSize', 'Grain size', { min: 0 })}
      </Section>
      <Section title="Lens and perspective">
        {geometry('distortion', 'Distortion')}
        {geometry('vertical', 'Vertical')}
        {geometry('horizontal', 'Horizontal')}
      </Section>
    </>
  )
}
