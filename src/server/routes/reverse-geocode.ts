import type { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import type { LoaFetcher } from '../loa.js';
import { reverseGeocode, type ExternalReverseGeocoder } from '../reverse-geocode.js';

export function createReverseGeocodeRoute(
  db: DatabaseSync,
  externalGeocoder?: ExternalReverseGeocoder,
  loaFetcher?: LoaFetcher
) {
  const app = new Hono();

  app.get('/', async (c) => {
    const latRaw = c.req.query('lat');
    const lngRaw = c.req.query('lng');
    const projectIdRaw = c.req.query('projectId');

    if (latRaw === undefined || lngRaw === undefined || latRaw === '' || lngRaw === '') {
      return c.json({ error: '緯度(lat)と経度(lng)を指定してください。' }, 400);
    }

    const lat = Number(latRaw);
    const lng = Number(lngRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return c.json({ error: '有効な緯度・経度を指定してください。' }, 400);
    }

    const projectId =
      projectIdRaw !== undefined && projectIdRaw !== '' ? Number(projectIdRaw) : undefined;
    const validProjectId =
      projectId !== undefined && Number.isInteger(projectId) && projectId > 0
        ? projectId
        : undefined;

    const result = await reverseGeocode(db, lat, lng, {
      projectId: validProjectId,
      externalGeocoder,
      loaFetcher,
    });

    if (!result) {
      return c.json({ error: 'この緯度経度から住所を取得できませんでした。' }, 404);
    }

    return c.json(result);
  });

  return app;
}
