import type { ReactNode } from 'react'

/** Which sections are open, remembered while the program runs. */
const remembered = new Map<string, boolean>()

export function Section({ title, open = false, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="section" open={remembered.get(title) ?? open} onToggle={(event) => remembered.set(title, event.currentTarget.open)}>
      <summary>{title}</summary>
      <div className="section-body">{children}</div>
    </details>
  )
}
