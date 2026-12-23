import url from './lenses.data.json?url'
import type { LensData } from './lens'

let data: Promise<LensData> | null = null
export const loadLenses = (): Promise<LensData> => (data ??= fetch(url).then((response) => response.json() as Promise<LensData>))
