import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import { defineConfig } from 'vite'

function normalizeBasePath(value) {
  const trimmed = (value || '').trim()
  if (!trimmed || trimmed === '/') return '/'
  const cleaned = trimmed.replace(/^\/+|\/+$/g, '')
  return cleaned ? `/${cleaned}/` : '/'
}

// https://vite.dev/config/
export default defineConfig({
  base: normalizeBasePath(process.env.VITE_BASE_PATH),
  server: {
    proxy: {
      '/api': 'http://localhost:3001',
    },
  },
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
  ],
})
