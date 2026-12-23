import { useEffect } from 'react'

/** Turns the size slider, 1 to 100, into a radius. Small sizes get finer steps. */
export const brushRadius = (slider: number): number => 0.002 + (slider / 100) ** 2 * 0.3

/** [ and ] change the brush size, as in most photo editors. */
export function useSizeKeys(size: number, onSize: (size: number) => void): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement && event.target.type !== 'range') return
      if (event.key === '[') onSize(Math.max(1, size - 3))
      if (event.key === ']') onSize(Math.min(100, size + 3))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [size, onSize])
}
