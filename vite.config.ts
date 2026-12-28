import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative base for GitHub Pages subpath deployment
  // Set to '/flashdock/' so the site works at https://stacksr.com/flashdock/
  // Set to './' for user/repo default at https://saurabhritu.github.io/flashdock/
  base: '/flashdock/',
  build: {
    target: 'es2022',
  },
  test: {
    environment: 'node',
    include: ['src/__tests__/**/*.test.ts'],
  },
});
