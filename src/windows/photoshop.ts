import type { OpenedFile, PhotoshopApi } from '@shared/types'
import { mountPhotoshopWorkspace } from '../photoshop/index.ts'

// This page belongs to the Photoshop program, so its bridge is the Photoshop one.
const api = (window as unknown as { api: PhotoshopApi }).api

async function decode(file: OpenedFile) {
  const bitmap = await createImageBitmap(new Blob([file.bytes]))
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const context = canvas.getContext('2d')!
  context.drawImage(bitmap, 0, 0)
  bitmap.close()
  const { width, height, data } = context.getImageData(0, 0, canvas.width, canvas.height)
  return { name: file.name, width, height, pixels: data }
}

document.documentElement.style.height = '100%'
document.body.style.cssText = 'margin:0;height:100%;overflow:hidden'
const root = document.getElementById('root')!
root.style.height = '100%'

const workspace = mountPhotoshopWorkspace(root, {
  host: { openFile: (extensions) => api.openFile(extensions), saveFile: (name, bytes) => api.saveFile(name, bytes) }
})
// The main process turns this into a "Close without saving?" question.
window.addEventListener('beforeunload', (event) => {
  if (workspace.hasUnsavedChanges()) event.preventDefault()
})

const sent = await api.initialFile()
if (sent) {
  try {
    await workspace.openImage(await decode(sent))
  } catch (error) {
    alert(`Couldn’t open ${sent.name}. ${error instanceof Error ? error.message : ''}`)
  }
}
