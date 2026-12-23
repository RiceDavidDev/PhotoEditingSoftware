import { registerExportIpc } from './export'
import { registerHandoffIpc } from './handoff'
import { registerLibraryIpc } from './library'
import { startProgram } from './window'

startProgram({
  id: 'lightroom',
  name: 'Lightroom side',
  root: import.meta.dirname,
  register: () => {
    registerLibraryIpc()
    registerExportIpc()
    registerHandoffIpc(import.meta.dirname)
  }
})
