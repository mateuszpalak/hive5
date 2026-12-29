import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const SERVER = process.env['HIVE_DEV_SERVER'] ?? 'http://127.0.0.1:3560';

const host = process.env['TAURI_DEV_HOST'];

const APP_VERSION = (JSON.parse(readFileSync(new URL('../desktop/package.json', import.meta.url), 'utf8')) as { version: string }).version;

const versionInHtml: Plugin = { name: 'hive5-version-in-html', transformIndexHtml: (html) => html.replaceAll('__APP_VERSION__', APP_VERSION) };

const ZOD_AND_ITS_CONFIG = /[\\/]node_modules[\\/]zod[\\/]|[\\/]src[\\/]lib[\\/]zod-without-eval\.ts$/;

export default defineConfig({
  plugins: [react(), tailwindcss(), versionInHtml],
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  clearScreen: false,
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  server: {
    port: 5173,
    strictPort: true,
    host: host || '127.0.0.1',
    hmr: host ? { protocol: 'ws', host, port: 5174 } : undefined,
    proxy: {
      '/api': { target: SERVER, changeOrigin: false },
      '/auth': { target: SERVER, changeOrigin: false },
      '/mcp': { target: SERVER, changeOrigin: false },
      '/webhooks': { target: SERVER, changeOrigin: false },
      '/a2a': { target: SERVER, changeOrigin: false },
      '/ws': { target: SERVER, ws: true, changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: ['es2023', 'safari16', 'chrome120'],
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      input: { main: fileURLToPath(new URL('./index.html', import.meta.url)), companion: fileURLToPath(new URL('./companion.html', import.meta.url)) },
      output: { codeSplitting: { groups: [{ name: 'zod', test: ZOD_AND_ITS_CONFIG }] } },
    },
  },
});
