import { defineConfig } from 'vitest/config';

// Unit tests run in Node without the Cloudflare/Vite app plugins.
export default defineConfig({
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
});
