import type { Flag } from '@shared/types'
import { flag, rate } from '../store'

export function RatingControls({ rating, flagged }: { rating: number; flagged: Flag }) {
  return (
    <div className="rating-controls">
      <div className="stars" role="group" aria-label="Rating">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} aria-label={`${n} stars`} aria-pressed={n <= rating} title={`Press ${n}`} onClick={() => rate(n === rating ? 0 : n)}>
            ★
          </button>
        ))}
      </div>
      <button aria-pressed={flagged === 'pick'} title="Press P" onClick={() => flag(flagged === 'pick' ? null : 'pick')}>
        Pick
      </button>
      <button aria-pressed={flagged === 'reject'} title="Press X" onClick={() => flag(flagged === 'reject' ? null : 'reject')}>
        Reject
      </button>
    </div>
  )
}
