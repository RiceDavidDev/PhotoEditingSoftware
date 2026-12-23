interface Props<T extends string> {
  tabs: readonly (readonly [T, string])[]
  value: T
  onChange: (value: T) => void
  label: string
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: Props<T>) {
  return (
    <div className="tab-row" role="tablist" aria-label={label}>
      {tabs.map(([id, name]) => (
        <button key={id} role="tab" aria-selected={id === value} onClick={() => onChange(id)}>
          {name}
        </button>
      ))}
    </div>
  )
}
