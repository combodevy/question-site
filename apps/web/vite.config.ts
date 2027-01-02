import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const REPO_ROOT = path.resolve(__dirname, '../..');

const ALLOWED_STATIC_PREFIXES = ['/english/', '/fonts/', '/media/'] as const;

const MIME_MAP: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function serveRootStaticPlugin(): Plugin {
  const handler = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const rawUrl = (req.url || '/').split('?')[0];
    // Never serve uploaded user media from repo root; /media/u/ is proxied to the API server
    if (rawUrl.startsWith('/media/u/')) {
      next();
      return;
    }
    const matchedPrefix = ALLOWED_STATIC_PREFIXES.find((p) => rawUrl.startsWith(p));
    if (!matchedPrefix) {
      next();
      return;
    }
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('Allow', 'GET, HEAD');
      res.end('Method Not Allowed');
      return;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawUrl);
    } catch {
      res.statusCode = 400;
      res.end('Bad Request');
      return;
    }
    if (decoded.includes('\0') || decoded.includes('\\')) {
      res.statusCode = 400;
      res.end('Bad Request');
      return;
    }
    const subdirName = matchedPrefix.slice(1, -1);
    const allowedDir = path.resolve(REPO_ROOT, subdirName);
    const rel = decoded.replace(/^\/+/, '');
    const resolved = path.resolve(REPO_ROOT, rel);
    if (!resolved.startsWith(allowedDir + path.sep)) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }
    try {
      const realAllowedDir = fs.realpathSync(allowedDir);
      const realFile = fs.realpathSync(resolved);
      if (!realFile.startsWith(realAllowedDir + path.sep)) {
        res.statusCode = 403;
        res.end('Forbidden');
        return;
      }
      const stat = fs.statSync(realFile);
      if (stat.isFile()) {
        const ext = path.extname(realFile).toLowerCase();
        const contentType = MIME_MAP[ext];
        if (!contentType) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        res.setHeader('Content-Type', contentType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        if (method === 'HEAD') {
          res.setHeader('Content-Length', String(stat.size));
          res.end();
          return;
        }
        const stream = fs.createReadStream(realFile);
        stream.on('error', () => {
          if (!res.headersSent) {
            res.statusCode = 500;
            res.end('Read Error');
          } else {
            res.destroy();
          }
        });
        stream.pipe(res);
        return;
      }
    } catch {
      // fall through
    }
    next();
  };

  return {
    name: 'serve-repo-root-static',
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    serveRootStaticPlugin(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: null,
      filename: 'sw.js',
      includeAssets: [],
      manifest: {
        name: 'Question Bank',
        short_name: 'Question Bank',
        start_url: '/index.html',
        display: 'standalone',
        background_color: '#F7F6F2',
        theme_color: '#0F766E',
        description: '离线优先的在线题库与智能刷题系统',
        icons: [
          {
            src: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%230F766E' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z'/%3E%3C/svg%3E",
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [
          /^\/api(?:\/|$)/i,
          /^\/admin(?:\/|\.html|$)/i,
          /^\/lab(?:\/|\.html|$)/i,
          /^\/english\//i,
          /^\/fonts\//i,
          /^\/media\//i,
        ],
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        globIgnores: ['**/admin.html', '**/assets/admin-*'],
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/(english|fonts)\//.test(url.pathname),
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'qs-static-assets',
              expiration: {
                maxEntries: 200,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
              cacheableResponse: {
                statuses: [200],
              },
            },
          },
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/media\//.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'qs-user-media',
              expiration: {
                maxEntries: 500,
                maxAgeSeconds: 90 * 24 * 60 * 60,
              },
              cacheableResponse: {
                statuses: [200],
              },
            },
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@qs/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/media/u': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
      '/media/u': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        lab: path.resolve(__dirname, 'lab.html'),
        admin: path.resolve(__dirname, 'admin.html'),
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/dexie')) {
            return 'vendor-dexie';
          }
          if (id.includes('node_modules/pinyin-pro')) {
            return 'vendor-pinyin';
          }
          return undefined;
        },
      },
    },
  },
});
