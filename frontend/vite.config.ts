import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteStaticCopy } from 'vite-plugin-static-copy'

// pdf.js loads these by name when a PDF needs them: fonts it does not embed, Asian text, JPEG 2000 images.
const pdfAssets = ['cmaps', 'standard_fonts', 'wasm', 'iccs'].map((folder) => ({
  src: `node_modules/pdfjs-dist/${folder}`,
  dest: 'pdfjs',
}))

export default defineConfig({
  // Two dev servers must not share this folder: the second makes the files of the first outdated.
  cacheDir: process.env.VITE_CACHE_DIR || 'node_modules/.vite',
  plugins: [react(), viteStaticCopy({ targets: pdfAssets })],
  build: { target: 'es2022' },
  optimizeDeps: { include: ['pdfjs-dist'], esbuildOptions: { target: 'es2022' } },
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.API_TARGET || 'http://127.0.0.1:8001',
        changeOrigin: true,
      }
    }
  }
})
