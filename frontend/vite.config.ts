import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig(({ command }) => ({
  plugins: [react()],
  resolve: {
    alias: {
      'gaussian-splats-3d': fileURLToPath(new URL(
        './src/avatar/vendor/gaussian-vrm/gaussian-splats-3d.module.js', import.meta.url
      ))
    }
  },
  build: {
    rollupOptions: {
      input: {
        app: fileURLToPath(new URL('./index.html', import.meta.url)),
        avatar: fileURLToPath(new URL('./avatar-engine/index.html', import.meta.url))
      }
    }
  },
  define: {
    // Use the Vite command so even `vite build --mode development` stays live.
    __ALLOW_MOCK__: JSON.stringify(command === 'serve')
  }
}))
