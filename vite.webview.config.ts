// Builds the Ruang UI for the VS Code webview into extension/media (fixed names, relative imports).
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: './',
  publicDir: false,
  define: { 'import.meta.env.VITE_RUANG_EDITION': JSON.stringify('claude-code') },
  build: {
    outDir: 'extension/media',
    emptyOutDir: true,
    chunkSizeWarningLimit: 1100,
    rollupOptions: {
      input: { webview: 'extension/webview/main.tsx' },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: '[name][extname]',
      },
    },
  },
})
