import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
// base './': every asset URL is relative, so the build works from any sub-path
// (e.g. https://<user>.github.io/PianoWebApp/). Routing is hash-based, so no server rewrites are needed.
export default defineConfig({
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  // OSMD is ~1.5 MB minified; it is loaded on demand when sheet music is shown.
  build: { chunkSizeWarningLimit: 1600 },
})
