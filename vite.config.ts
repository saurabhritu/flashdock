import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative base so the built site works from any static host or subpath
  // (GitHub Pages project sites, Cloudflare Pages, S3, a USB stick, …).
  base: './',
  build: {
    target: 'es2022',
  },
  test: {
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
  },
});
