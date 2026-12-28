import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@cc-editor/core': resolve(__dirname, 'packages/core/src/index.ts'),
      '@cc-editor/project-model': resolve(__dirname, 'packages/project-model/src/index.ts'),
      '@cc-editor/editor-core': resolve(__dirname, 'packages/editor-core/src/index.ts'),
      '@cc-editor/engine-3d': resolve(__dirname, 'packages/engine-3d/src/index.ts'),
      '@cc-editor/engine-2d': resolve(__dirname, 'packages/engine-2d/src/index.ts'),
      '@cc-editor/video': resolve(__dirname, 'packages/video/src/index.ts'),
      '@cc-editor/runtime': resolve(__dirname, 'packages/runtime/src/index.ts')
    }
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['packages/**/__tests__/**/*.test.ts', 'apps/**/__tests__/**/*.test.ts']
  }
});
