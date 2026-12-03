import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('../src/', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      include: [
        'src/lib/config.ts',
        'src/lib/validation.ts',
        'src/lib/providers/cartesia.ts',
        'src/lib/providers/audio-ml-client.ts',
        'src/lib/providers/google-auth.ts',
        'src/lib/consent.ts',
        'src/lib/safety/policy.ts',
        'src/lib/safety/keyword-classifier.ts',
        'src/lib/safety/message-classifier.ts',
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        statements: 80,
        branches: 75,
      },
    },
  },
});
