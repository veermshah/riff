import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { accountHosts } from './src/shared/accountConfig'

// Browser build of the renderer, deployed to Vercel as a static site.
export default defineConfig({
  root: resolve('src/renderer'),
  base: '/',
  plugins: [react()],
  resolve: { alias: { '@shared': resolve('src/shared') } },
  // The page's security policy lets it talk to the account's servers, wherever those are.
  define: { 'import.meta.env.VITE_ACCOUNT_HOSTS': JSON.stringify(accountHosts()) },
  build: { outDir: resolve('dist-web'), emptyOutDir: true, chunkSizeWarningLimit: 2000 }
})
