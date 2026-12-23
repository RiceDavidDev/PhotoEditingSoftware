import { useEffect } from 'react'
import { DevelopView } from './develop/DevelopView'
import { ExportDialog } from './export/ExportDialog'
import { LibraryView } from './library/LibraryView'
import { copyLook, flag, loadLibrary, open, pasteLook, rate, redo, step, undo, useStore, visiblePhotos } from './store'

function onKey(event: KeyboardEvent): void {
  const { view, activeId, exporting, photos, filter } = useStore.getState()
  const target = event.target
  if (exporting || target instanceof HTMLSelectElement) return
  if (target instanceof HTMLInputElement && target.type !== 'range') return
  const key = event.key.toLowerCase()

  if (event.ctrlKey || event.metaKey) {
    if (key === 'z') event.shiftKey ? redo() : undo()
    else if (key === 'y') redo()
    else if (key === 'c' && event.shiftKey) copyLook()
    else if (key === 'v' && event.shiftKey) pasteLook()
    else if (key === 'e' && activeId) useStore.setState({ exporting: true })
    else if (key === 'a' && view === 'library') useStore.setState({ selected: visiblePhotos(photos, filter).map(({ id }) => id) })
    else return
    event.preventDefault()
    return
  }
  if (/^[0-5]$/.test(key)) rate(Number(key))
  else if (key === 'p') flag('pick')
  else if (key === 'x') flag('reject')
  else if (key === 'u') flag(null)
  else if (key === 'g') useStore.setState({ view: 'library' })
  else if (key === 'd' && activeId) open(activeId, 'develop')
  // A focused slider uses the arrow keys itself.
  else if (key === 'arrowright' && !(target instanceof HTMLInputElement)) step(1)
  else if (key === 'arrowleft' && !(target instanceof HTMLInputElement)) step(-1)
}

export function App() {
  const { view, activeId, selected, exporting, message } = useStore()
  useEffect(() => {
    void loadLibrary()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div className="app">
      <header>
        <nav aria-label="Workspace">
          <button aria-pressed={view === 'library'} title="Press G" onClick={() => useStore.setState({ view: 'library' })}>
            Library
          </button>
          <button aria-pressed={view === 'develop'} title="Press D" disabled={!activeId} onClick={() => open(activeId!, 'develop')}>
            Develop
          </button>
        </nav>
        <button disabled={view === 'develop' ? !activeId : !selected.length} onClick={() => useStore.setState({ exporting: true })}>
          Export
        </button>
      </header>
      {view === 'library' ? <LibraryView /> : <DevelopView />}
      {exporting && <ExportDialog />}
      {message && (
        <div className="message" role="status">
          {message}
        </div>
      )}
    </div>
  )
}
