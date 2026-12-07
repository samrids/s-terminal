import { defineConfig } from 'vitest/config';

// Unit tests for the renderer's pure logic (no DOM, no Tauri): `npm test`.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
