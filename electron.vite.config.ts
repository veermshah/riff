import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  // Everything main needs is built into its own file, so the packaged app ships
  // no node_modules (electron-builder.yml leaves them out).
  main: {
    build: { externalizeDeps: false },
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  preload: {
    build: { externalizeDeps: false, rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: {
    plugins: [react()],
    // On the desktop only the main process talks to the account's servers.
    define: { 'import.meta.env.VITE_ACCOUNT_HOSTS': '""' },
    resolve: { alias: { '@shared': resolve('src/shared') } }
  }
})
