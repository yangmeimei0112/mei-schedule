import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

function meiSwPrecachePlugin() {
  return {
    name: 'mei-sw-precache-manifest',
    apply: 'build' as const,
    closeBundle() {
      const distDir = path.resolve(process.cwd(), 'dist');
      const swPath = path.join(distDir, 'sw.js');
      const assetsDir = path.join(distDir, 'assets');
      if (!fs.existsSync(swPath) || !fs.existsSync(assetsDir)) return;

      const assetUrls = fs
        .readdirSync(assetsDir)
        .filter((f) => /\.(js|css)$/i.test(f))
        .sort()
        .map((f) => `/assets/${f}`);

      const swSrc = fs.readFileSync(swPath, 'utf8');
      const marker = '/*__MEI_BUILD_ASSETS__*/ []';
      if (swSrc.includes(marker)) {
        fs.writeFileSync(
          swPath,
          swSrc.replace(marker, JSON.stringify(assetUrls)),
          'utf8'
        );
      }
    }
  };
}

export default defineConfig({
  base: process.env.ELECTRON_BUILD === '1' ? './' : '/',
  plugins: [react(), meiSwPrecachePlugin()],
  server: {
    port: 5174,
    host: true
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/@supabase/')) {
            return 'vendor-supabase';
          }
          if (id.includes('node_modules/lucide-react/')) {
            return 'vendor-lucide';
          }
          return undefined;
        }
      }
    }
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/__tests__/setup.ts'],
    css: false
  }
});
