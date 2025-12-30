import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The UI talks to the engine via /api/* (proxied to http://127.0.0.1:7777)
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:7777',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
})
