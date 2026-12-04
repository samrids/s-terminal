import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const xtermVersion = (
  JSON.parse(readFileSync(resolve(__dirname, 'node_modules/@xterm/xterm/package.json'), 'utf8')) as { version: string }
).version;

// The renderer only; the backend is Rust (src-tauri), started by `tauri dev`.
export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  clearScreen: false,
  define: {
    __XTERM_VERSION__: JSON.stringify(xtermVersion),
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: resolve(__dirname, 'out/renderer'),
    emptyOutDir: true,
    target: 'es2023',
  },
  plugins: [react()],
});
