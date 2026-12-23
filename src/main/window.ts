import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, dialog, net, protocol, shell } from 'electron'

const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']

// The built window is served from app://ui instead of file://, so workers and
// WebAssembly (the RAW decoder) load under normal web security rules.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

const csp = (scripts: string): string => [
  "default-src 'self'",
  `script-src 'self' ${scripts}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "worker-src 'self' blob:"
].join('; ')
const PAGE_CSP = csp("'wasm-unsafe-eval'")
// The RAW decoder builds small functions from strings as it starts. Only its
// worker may do that, and a worker can't reach the page or the file bridge.
const DECODER_CSP = csp("'unsafe-eval'")

function serveRenderer(root: string): void {
  const rendererRoot = join(root, '../renderer')
  protocol.handle('app', async (request) => {
    const file = join(rendererRoot, decodeURIComponent(new URL(request.url).pathname))
    if (!file.startsWith(rendererRoot)) return new Response('Not found', { status: 404 })
    const response = await net.fetch(pathToFileURL(file).toString())
    const headers = new Headers(response.headers)
    const decoder = /^worker-[\w-]+\.js$/.test(basename(file))
    headers.set('Content-Security-Policy', decoder ? DECODER_CSP : PAGE_CSP)
    return new Response(response.body, { status: response.status, headers })
  })
}

/** Files that a window was opened to show, by the window's webContents id. */
const sentFiles = new Map<number, string>()
export const fileSentTo = (webContentsId: number): string | undefined => sentFiles.get(webContentsId)

function createWindow(program: Program, file?: string): void {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#1c1c1c',
    autoHideMenuBar: true,
    webPreferences: { preload: join(program.root, `../preload/${program.id}.cjs`) }
  })
  const { id } = window.webContents
  if (file) sentFiles.set(id, file)
  window.once('closed', () => sentFiles.delete(id))
  window.once('ready-to-show', () => window.show())
  // Links open in the browser; nothing may navigate the app window itself.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  // A page with unsaved work asks to stay open. Let the person decide.
  window.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning',
      message: 'Close without saving?',
      detail: 'Your latest changes have not been saved and will be lost.',
      buttons: ['Close without saving', 'Keep editing'],
      defaultId: 1,
      cancelId: 1
    })
    if (choice === 0) event.preventDefault()
  })
  void window.loadURL(`${devUrl ?? 'app://ui'}/windows/${program.id}.html`)
}

export interface Program {
  id: 'lightroom' | 'photoshop'
  /** Window title, and the name of the program's own data folder. */
  name: string
  /** The built main folder, out/main. */
  root: string
  /** Connects the program's file access before its window opens. */
  register: () => void
}

/**
 * Starts one of the two programs. Each runs as its own process with its own data.
 *
 * Only one copy of a program runs at a time, because two copies would overwrite
 * each other's catalog. Starting it again brings its window forward, or opens
 * another window in the same copy if a photo was sent along.
 */
export function startProgram(program: Program): void {
  app.setName(program.name)
  app.setPath('userData', join(app.getPath('appData'), 'PhotoEditingSoftware', program.id))

  const file = process.argv.find((argument) => argument.startsWith('--open='))?.slice('--open='.length)
  // The second value is handed to the copy that is already running.
  if (!app.requestSingleInstanceLock({ file })) {
    app.quit()
    return
  }
  app.on('second-instance', (_event, _argv, _folder, sent) => {
    const [window] = BrowserWindow.getAllWindows()
    const sentFile = (sent as { file?: string }).file
    if (sentFile || !window) return void app.whenReady().then(() => createWindow(program, sentFile))
    if (window.isMinimized()) window.restore()
    window.focus()
  })

  void app.whenReady().then(() => {
    serveRenderer(program.root)
    program.register()
    createWindow(program, file)
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow(program)
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
