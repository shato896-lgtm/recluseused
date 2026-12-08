import { createReadStream, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** 開発中も本番と同じ /api/ai/* と /api/brands/* を使えるようにする（静的ビルド時はサーバーモジュールを読み込まない） */
function aiProxyPlugin(env: Record<string, string>): Plugin {
  const downloadFiles: Record<string, string> = {
    '/__download/recluse-lolipop.zip': resolve(process.cwd(), 'recluse-lolipop.zip'),
    '/__download/recluse-deploynow.zip': resolve(process.cwd(), 'recluse-deploynow.zip'),
  };

  async function loadServerMiddlewares() {
    const aiPath = resolve(process.cwd(), 'server/aiProxy.mjs');
    const dbPath = resolve(process.cwd(), 'server/brandDb.mjs');
    if (!existsSync(aiPath) || !existsSync(dbPath)) return null;
    const { createAiProxy } = await import(pathToFileURL(aiPath).href);
    const { createBrandApi } = await import(pathToFileURL(dbPath).href);
    return {
      proxy: createAiProxy(env),
      brands: createBrandApi(env.BRAND_DB_PATH || 'data/brands.sqlite'),
    };
  }

  return {
    name: 'recluse-ai-proxy',
    async configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url || '').split('?')[0];
        const target = downloadFiles[path];
        if (!target) return next();
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.statusCode = 405;
          res.end('Method Not Allowed');
          return;
        }
        if (!existsSync(target)) {
          res.statusCode = 404;
          res.end('Not Found');
          return;
        }
        const filename = path.split('/').pop() || 'recluse.zip';
        const { size } = statSync(target);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', String(size));
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        createReadStream(target).pipe(res);
      });
      const mw = await loadServerMiddlewares();
      if (mw) {
        server.middlewares.use(mw.brands);
        server.middlewares.use(mw.proxy);
      }
    },
    async configurePreviewServer(server) {
      const mw = await loadServerMiddlewares();
      if (mw) {
        server.middlewares.use(mw.brands);
        server.middlewares.use(mw.proxy);
      }
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const env = { ...process.env, ...loadEnv(mode, process.cwd(), '') } as Record<string, string>;
  const port = 3000;
  return {
    base: env.VITE_BASE || (command === 'build' ? './' : '/'),
    plugins: [react(), aiProxyPlugin(env)],
    server: {
      port,
      host: '0.0.0.0',
      hmr: process.env.DISABLE_HMR !== 'true',
    },
    preview: { port, host: '0.0.0.0' },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            const p = id.split(String.fromCharCode(92)).join('/');
            if (/node_modules\/(react|react-dom|scheduler)\//.test(p)) return 'react';
            if (p.includes('node_modules/lucide-react')) return 'icons';
            if (p.includes('/src/data/appraisal/')) return 'appraisal';
            return undefined;
          },
        },
      },
    },
  };
});
