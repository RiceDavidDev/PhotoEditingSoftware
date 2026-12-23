/** Small line drawings for the tool tabs, on a 20 by 20 grid. */
const PATHS = {
  edit: 'M3 6h6M13 6h4M3 14h3M10 14h7M11 4v4M8 12v4',
  crop: 'M6 2v12h12M2 6h12v12',
  heal: 'M7.2 3.6 16.4 12.8a2.5 2.5 0 0 1-3.6 3.6L3.6 7.2a2.5 2.5 0 0 1 3.6-3.6ZM8.6 9.4h.01M11.4 10.6h.01M10.6 8.6h.01M9.4 11.4h.01',
  mask: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM10 3v14M10 6h5.6M10 10h7M10 14h5.6',
  info: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM10 9v5M10 6.4h.01'
}
export type IconName = keyof typeof PATHS

export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" viewBox="0 0 20 20" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  )
}
