import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  base: './',
  plugins: [vue()],
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true
      }
    }
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: true,
    rolldownOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'three';
          if (id.includes('node_modules/konva')) return 'konva';
          if (id.includes('node_modules/hls.js') || id.includes('node_modules/mpegts.js')) return 'video';
          if (id.includes('node_modules/vue') || id.includes('node_modules/pinia')) return 'vue-vendor';
          return undefined;
        }
      }
    }
  }
});
