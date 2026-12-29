import { Hono } from 'hono';
import type { MunicipalityMaster } from '../../shared/types.js';

function normalizeQuery(text: string): string {
  return text.replace(/[\s\u3000]+/g, '').toLowerCase();
}

export function createMunicipalitiesRoute(municipalities: MunicipalityMaster[]) {
  const app = new Hono();

  const indexed = municipalities.map((item) => ({
    item,
    normalizedFull: normalizeQuery(item.fullName),
    normalizedMuni: normalizeQuery(item.municipality),
  }));

  app.get('/', (c) => {
    const qRaw = c.req.query('q') ?? '';
    const q = normalizeQuery(qRaw);
    const limitParam = Number(c.req.query('limit') ?? '50');
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.floor(limitParam), 1), 100) : 50;

    if (!q) {
      return c.json({ items: municipalities.slice(0, limit) });
    }

    // 前方一致を優先し、次に部分一致
    const prefixMatches: MunicipalityMaster[] = [];
    const partialMatches: MunicipalityMaster[] = [];

    for (const entry of indexed) {
      if (entry.normalizedFull.startsWith(q) || entry.normalizedMuni.startsWith(q)) {
        prefixMatches.push(entry.item);
      } else if (entry.normalizedFull.includes(q)) {
        partialMatches.push(entry.item);
      }
      if (prefixMatches.length >= limit) break;
    }

    const items = [...prefixMatches, ...partialMatches].slice(0, limit);
    return c.json({ items });
  });

  return app;
}
