import fs from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { MunicipalityMaster } from '../shared/types.js';
import type { LoaFetcher } from './loa.js';
import type { ExternalReverseGeocoder } from './reverse-geocode.js';
import { createDistrictsRoute } from './routes/districts.js';
import { createMunicipalitiesRoute } from './routes/municipalities.js';
import { createProjectsRoute } from './routes/projects.js';
import { createReverseGeocodeRoute } from './routes/reverse-geocode.js';
import { createDistrictSpotsRoute, createSpotsRoute } from './routes/spots.js';

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

export interface CreateAppOptions {
  db: DatabaseSync;
  municipalities: MunicipalityMaster[];
  uploadsDir: string;
  staticDir?: string;
  loaFetcher?: LoaFetcher;
  externalReverseGeocoder?: ExternalReverseGeocoder;
}

export function createApp(opts: CreateAppOptions) {
  const { db, municipalities, uploadsDir, staticDir, loaFetcher, externalReverseGeocoder } = opts;
  const app = new Hono();

  app.use('/api/*', cors());

  app.get('/api/health', (c) => c.json({ ok: true }));
  app.route('/api/municipalities', createMunicipalitiesRoute(municipalities));
  app.route(
    '/api/projects',
    createProjectsRoute({ db, municipalities, uploadsDir, loaFetcher })
  );
  app.route('/api/districts', createDistrictsRoute(db, loaFetcher));
  app.route('/api/districts', createDistrictSpotsRoute(db, uploadsDir));
  app.route('/api/spots', createSpotsRoute(db, uploadsDir));
  app.route('/api/reverse-geocode', createReverseGeocodeRoute(db, externalReverseGeocoder, loaFetcher));

  // アップロード画像配信（パストラバーサル防止）
  app.get('/uploads/:filename', async (c) => {
    const filename = c.req.param('filename');
    if (!/^[a-zA-Z0-9._-]+$/.test(filename) || filename.includes('..')) {
      return c.json({ error: 'Invalid filename' }, 400);
    }
    const filePath = path.resolve(uploadsDir, filename);
    const resolvedUploads = path.resolve(uploadsDir);
    if (!filePath.startsWith(resolvedUploads + path.sep)) {
      return c.json({ error: 'Invalid path' }, 400);
    }
    try {
      const data = await fs.readFile(filePath);
      const ext = path.extname(filename).toLowerCase();
      return c.body(data, 200, {
        'Content-Type': MIME_BY_EXT[ext] ?? 'application/octet-stream',
        'Cache-Control': 'public, max-age=86400',
      });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return c.notFound();
      }
      throw err;
    }
  });

  // 本番用: dist/client の静的ファイル配信 & SPAフォールバック
  if (staticDir) {
    const resolvedStatic = path.resolve(staticDir);
    app.get('*', async (c) => {
      const reqPath = c.req.path;
      if (reqPath.startsWith('/api/') || reqPath.startsWith('/uploads/')) {
        return c.notFound();
      }

      const relPath = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const candidate = path.resolve(resolvedStatic, relPath);
      if (!candidate.startsWith(resolvedStatic + path.sep) && candidate !== resolvedStatic) {
        return c.json({ error: 'Forbidden' }, 403);
      }

      try {
        const stat = await fs.stat(candidate);
        if (stat.isFile()) {
          const data = await fs.readFile(candidate);
          const ext = path.extname(candidate).toLowerCase();
          return c.body(data, 200, {
            'Content-Type': MIME_BY_EXT[ext] ?? 'application/octet-stream',
          });
        }
      } catch {
        // SPA フォールバックへ
      }

      try {
        const indexHtml = await fs.readFile(path.join(resolvedStatic, 'index.html'));
        return c.body(indexHtml, 200, {
          'Content-Type': 'text/html; charset=utf-8',
        });
      } catch {
        return c.text('Frontend build not found. Run npm run build first.', 404);
      }
    });
  }

  return app;
}
