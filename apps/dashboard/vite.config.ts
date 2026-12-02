import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

// Built into the bashirweb package so `bashirweb server start` (and the Docker image) serve it at `/`.
const outDir = fileURLToPath(new URL('../../packages/bashirweb/dist/dashboard', import.meta.url));
// `pnpm dev` proxies API calls to a running server (default http://127.0.0.1:7070).
const target = process.env.BASHIRWEB_DASHBOARD_API ?? 'http://127.0.0.1:7070';

export default defineConfig({
  plugins: [vue(), tailwindcss()],
  base: './',
  build: { outDir, emptyOutDir: true, sourcemap: false, modulePreload: { polyfill: false } },
  server: {
    host: '0.0.0.0',
    proxy: { '/v1': target, '/health': target },
  },
});
