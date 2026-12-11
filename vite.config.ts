import { defineConfig } from 'vitest/config';

const COOP_COEP_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

const API_PROXY = {
  '/api': {
    target: 'http://127.0.0.1:8765',
    changeOrigin: true,
    ws: true,
  },
};

export default defineConfig({
  server: {
    headers: COOP_COEP_HEADERS,
    proxy: API_PROXY,
  },
  preview: {
    headers: COOP_COEP_HEADERS,
    proxy: API_PROXY,
  },
  worker: {
    format: 'es',
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
