import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const SERVER = process.env['HIVE_DEV_SERVER'] ?? 'http://127.0.0.1:3560';

// Tauri dev: TAURI_DEV_HOST is set when developing on a mobile device.
const host = process.env['TAURI_DEV_HOST'];

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
      // A2A endpoints and agent cards (apps/server/src/modules/a2a)
      '/a2a': { target: SERVER, changeOrigin: false },
      '/ws': { target: SERVER, ws: true, changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: ['es2023', 'safari16', 'chrome120'],
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
});
