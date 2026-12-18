import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    lib: {
      entry: path.resolve(import.meta.dirname, 'src/index.tsx'),
      name: 'DevBatonWorkbenchViews',
      formats: ['es'],
      fileName: () => 'workbench-views.js'
    },
    rollupOptions: {
      output: {
        assetFileNames: (assetInfo) =>
          assetInfo.name && assetInfo.name.endsWith('.css') ? 'workbench-views.css' : '[name][extname]'
      }
    }
  }
});
