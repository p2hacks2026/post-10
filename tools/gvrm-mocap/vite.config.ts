import { defineConfig } from 'vite';

export default defineConfig({
  // 相対パスで出力して、どこに置いても動くようにする
  base: './',
  server: { port: 5173 },
});
