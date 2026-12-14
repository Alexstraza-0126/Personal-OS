import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/postcss';
import { defineConfig } from 'vite';

const localPath = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  root: localPath('.'),
  base: './',
  cacheDir: localPath('../../work/m2/preview-cache'),
  resolve: { alias: { '@': localPath('../..') } },
  css: { postcss: { plugins: [tailwindcss()] } },
  optimizeDeps: { include: ['@base-ui/react/select'] },
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5186, strictPort: false, fs: { allow: [localPath('../..')] } },
  build: { outDir: localPath('../../work/m2/preview-dist'), emptyOutDir: true },
});
