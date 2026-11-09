import { defineConfig } from 'vitest/config';

// The handler is a pure function of (request, deps), so tests run in Node with in-memory
// counters and a stubbed Jev; Cloudflare bindings are only wired up in src/index.ts.
export default defineConfig({
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
