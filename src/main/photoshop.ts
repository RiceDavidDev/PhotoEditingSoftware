import { registerDocumentIpc } from './documents'
import { startProgram } from './window'

startProgram({ id: 'photoshop', name: 'Photoshop side', root: import.meta.dirname, register: registerDocumentIpc })
