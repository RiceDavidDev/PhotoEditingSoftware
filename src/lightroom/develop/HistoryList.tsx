import { useEffect, useRef } from 'react'
import { goTo, useStore } from '../store'

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' })

/** Every edit to this photo, newest first. Click one to go back to it. */
export function HistoryList() {
  const { steps, position } = useStore((state) => state.history)
  const current = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [position])
  return (
    <div className="history">
      <p className="hint">Click a step to go back to it. Later steps stay until you make a new edit.</p>
      {steps
        .map((step, index) => (
          <button
            key={index}
            ref={index === position ? current : null}
            className={`plain ${index > position ? 'undone' : ''}`}
            aria-pressed={index === position}
            title={`${step.label}. ${day.format(step.at)}, ${time.format(step.at)}`}
            onClick={() => goTo(index)}
          >
            {step.label}
          </button>
        ))
        .reverse()}
    </div>
  )
}
