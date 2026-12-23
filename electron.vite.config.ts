import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

// Two programs share this project. Each has a main, a preload and a window entry.
const entries = (folder: string, extension: string) => ({
  lightroom: resolve(`src/${folder}/lightroom.${extension}`),
  photoshop: resolve(`src/${folder}/photoshop.${extension}`)
})
// A rebuild for one program must not delete files the other has open.
const keepOld = { emptyOutDir: false }
const alias = { '@shared': resolve('src/shared') }

export default defineConfig({
  main: { resolve: { alias }, build: { ...keepOld, rollupOptions: { input: entries('main', 'ts') } } },
  // Sandboxed preload scripts must be CommonJS, even in an ES module project.
  preload: {
    resolve: { alias },
    build: { ...keepOld, rollupOptions: { input: entries('preload', 'ts'), output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: {
    root: 'src',
    build: { ...keepOld, outDir: resolve('out/renderer'), rollupOptions: { input: entries('windows', 'html') } },
    resolve: { alias },
    plugins: [react()],
    worker: { format: 'es' },
    // libraw-wasm finds its worker and .wasm file relative to itself, which
    // Vite's dependency pre-bundling would break.
    optimizeDeps: { exclude: ['libraw-wasm'] }
  }
})
