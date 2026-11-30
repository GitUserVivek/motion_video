import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backendUrl = process.env['VITE_BACKEND_URL'] ?? 'http://localhost:3001';

// Consume workspace packages from source, not dist/. A stale or partially built
// dist/ would otherwise be served as-is and fail with missing exports or
// unresolved deep imports.
const sharedSrc = fileURLToPath(new URL('../shared/src/index.ts', import.meta.url));
// Deep import used by the frontend for built-in glyph previews; alias it
// directly so Vite resolves the source file without pulling the whole renderer
// (and its Remotion dependencies) into the frontend bundle.
const rendererIconsSrc = fileURLToPath(
  new URL('../renderer/src/utils/icons.tsx', import.meta.url),
);

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: '0.0.0.0',
    strictPort: true,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
      // Static mount of the backend's output directory (videos, thumbnails, …)
      '/output': {
        target: backendUrl,
        changeOrigin: true,
        secure: false,
      },
    },
  },
  resolve: {
    alias: {
      '@': '/src',
      '@edumotion/shared': sharedSrc,
      '@edumotion/renderer/dist/utils/icons.js': rendererIconsSrc,
    },
  },
});
