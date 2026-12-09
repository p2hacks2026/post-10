import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig(({ command }) => ({
  plugins: [react()],
  define: {
    // Use the Vite command so even `vite build --mode development` stays live.
    __ALLOW_MOCK__: JSON.stringify(command === 'serve')
  }
}))
