import type { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import type {
  BBox,
  DistrictDetail,
  DistrictStatus,
  GeoJsonGeometry,
  ProjectScope,
  SpotItem,
  SpotPhoto,
} from '../../shared/types.js';

import { subtractContainedDistricts } from '../dissolve.js';
import { buildAttachmentHeader, buildExportFeatureCollection } from '../geojson.js';
import {
  ensureDistrictSubpolygons,
  startMunicipalitySubpolygonsLoad,
  type LoaFetcher,
} from '../loa.js';
import { ensureProjectSpotColors } from '../spot-colors.js';

const VALID_STATUSES = new Set<DistrictStatus>(['unvisited', 'selected', 'completed']);

export function createDistrictsRoute(db: DatabaseSync, loaFetcher?: LoaFetcher) {
  const app = new Hono();

  app.get('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効な街区IDです。' }, 400);
    }

    const row = db
      .prepare(
        `SELECT
          d.id,
          d.project_id,
          d.scope AS district_scope,
          p.name AS project_name,
          p.scope AS project_scope,
          p.prefecture,
          p.municipality,
          d.name,
          d.full_name,
          d.loa_uri,
          d.status,
          d.geojson,
          d.center_lat,
          d.center_lng,
          d.bbox,
          d.updated_at
         FROM districts d
         INNER JOIN projects p ON p.id = d.project_id
         WHERE d.id = ?`
      )
      .get(id) as
      | {
          id: number;
          project_id: number;
          district_scope: ProjectScope;
          project_name: string;
          project_scope: ProjectScope;
          prefecture: string;
          municipality: string;
          name: string;
          full_name: string;
          loa_uri: string;
          status: DistrictStatus;
          geojson: string;
          center_lat: number;
          center_lng: number;
          bbox: string;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      return c.json({ error: '街区が見つかりません。' }, 404);
    }

    const districtScope: ProjectScope =
      row.district_scope === 'municipality' ? 'municipality' : 'district';

    const spotColors = ensureProjectSpotColors(db, row.project_id);

    const spotRows = (
      districtScope === 'municipality'
        ? db
            .prepare(
              `SELECT s.id, s.district_id, s.project_id, s.name, s.address, s.phone, s.url, s.comment, s.lat, s.lng,
                      s.color_id, c.color AS pin_color, c.label AS pin_color_label,
                      s.created_at, s.updated_at
               FROM spots s
               LEFT JOIN project_spot_colors c ON c.id = s.color_id
               WHERE s.project_id = ?
               ORDER BY s.id ASC`
            )
            .all(row.project_id)
        : db
            .prepare(
              `SELECT s.id, s.district_id, s.project_id, s.name, s.address, s.phone, s.url, s.comment, s.lat, s.lng,
                      s.color_id, c.color AS pin_color, c.label AS pin_color_label,
                      s.created_at, s.updated_at
               FROM spots s
               LEFT JOIN project_spot_colors c ON c.id = s.color_id
               WHERE s.district_id = ?
               ORDER BY s.id ASC`
            )
            .all(id)
    ) as unknown as Array<{
      id: number;
      district_id: number;
      project_id: number;
      name: string;
      address: string;
      phone: string;
      url: string;
      comment: string;
      lat: number;
      lng: number;
      color_id: number | null;
      pin_color: string | null;
      pin_color_label: string | null;
      created_at: string;
      updated_at: string;
    }>;

    const photoRows = (
      districtScope === 'municipality'
        ? db
            .prepare(
              `SELECT sp.id, sp.spot_id, sp.filename, sp.original_name, sp.mime_type, sp.created_at
               FROM spot_photos sp
               INNER JOIN spots s ON s.id = sp.spot_id
               WHERE s.project_id = ?
               ORDER BY sp.id ASC`
            )
            .all(row.project_id)
        : db
            .prepare(
              `SELECT sp.id, sp.spot_id, sp.filename, sp.original_name, sp.mime_type, sp.created_at
               FROM spot_photos sp
               INNER JOIN spots s ON s.id = sp.spot_id
               WHERE s.district_id = ?
               ORDER BY sp.id ASC`
            )
            .all(id)
    ) as unknown as Array<{
      id: number;
      spot_id: number;
      filename: string;
      original_name: string;
      mime_type: string;
      created_at: string;
    }>;

    const photosBySpot = new Map<number, SpotPhoto[]>();
    for (const p of photoRows) {
      const list = photosBySpot.get(p.spot_id) ?? [];
      list.push({
        id: p.id,
        spotId: p.spot_id,
        filename: p.filename,
        url: `/uploads/${encodeURIComponent(p.filename)}`,
        originalName: p.original_name,
        mimeType: p.mime_type,
        createdAt: p.created_at,
      });
      photosBySpot.set(p.spot_id, list);
    }

    const spots: SpotItem[] = spotRows.map((s) => ({
      id: s.id,
      districtId: s.district_id,
      projectId: s.project_id,
      name: s.name,
      address: s.address ?? '',
      phone: s.phone ?? '',
      url: s.url ?? '',
      comment: s.comment,
      lat: s.lat,
      lng: s.lng,
      colorId: s.color_id ?? null,
      color: s.pin_color ?? null,
      colorLabel: s.pin_color_label ?? '',
      createdAt: s.created_at,
      updatedAt: s.updated_at,
      photos: photosBySpot.get(s.id) ?? [],
    }));

    const projectScope: ProjectScope =
      row.project_scope === 'municipality' ? 'municipality' : 'district';

    let subpolygons;
    let subpolygonsLoading = false;
    let subpolygonsTotal = 0;
    let subpolygonsDone = 0;

    if (projectScope === 'municipality') {
      const state = startMunicipalitySubpolygonsLoad(db, row.id, loaFetcher);
      subpolygons = state.subpolygons;
      subpolygonsLoading = state.loading;
      subpolygonsTotal = state.total;
      subpolygonsDone = state.done;
    } else {
      subpolygons = await ensureDistrictSubpolygons(db, row.id, loaFetcher);
      subpolygonsTotal = subpolygons.length;
      subpolygonsDone = subpolygons.length;
    }

    // 街歩き地図の表示時のみ、内包する別街区ポリゴンをくり抜いて返す（DB・GeoJSON・PDFは変更しない）
    const rawGeometry = JSON.parse(row.geojson) as GeoJsonGeometry;
    const rawBBox = JSON.parse(row.bbox) as BBox;
    const otherRows = db
      .prepare(
        `SELECT name, geojson, bbox
         FROM districts
         WHERE project_id = ? AND scope = ? AND id != ?
         ORDER BY name COLLATE NOCASE ASC`
      )
      .all(row.project_id, districtScope, row.id) as unknown as Array<{
      name: string;
      geojson: string;
      bbox: string;
    }>;

    const { geometry: displayGeometry, excludedNames: excludedDistrictNames } =
      subtractContainedDistricts(
        rawGeometry,
        rawBBox,
        otherRows.map((other) => ({
          name: other.name,
          geojson: JSON.parse(other.geojson) as GeoJsonGeometry,
          bbox: JSON.parse(other.bbox) as BBox,
        }))
      );

    const detail: DistrictDetail = {
      id: row.id,
      projectId: row.project_id,
      projectName: row.project_name,
      projectScope,
      prefecture: row.prefecture,
      municipality: row.municipality,
      name: row.name,
      fullName: row.full_name,
      loaUri: row.loa_uri,
      status: row.status,
      geojson: displayGeometry,
      centerLat: row.center_lat,
      centerLng: row.center_lng,
      bbox: rawBBox,
      spots,
      spotColors,
      subpolygons,
      subpolygonsLoading,
      subpolygonsTotal,
      subpolygonsDone,
      excludedDistrictNames,
      updatedAt: row.updated_at,
    };

    return c.json(detail);
  });

  // 街区データ一式の GeoJSON エクスポート
  app.get('/:id/export/geojson', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効な街区IDです。' }, 400);
    }

    const row = db
      .prepare(
        `SELECT
          d.id,
          d.project_id,
          d.scope AS district_scope,
          p.name AS project_name,
          p.prefecture,
          p.municipality,
          d.name,
          d.full_name,
          d.loa_uri,
          d.status,
          d.geojson,
          d.center_lat,
          d.center_lng,
          d.updated_at
         FROM districts d
         INNER JOIN projects p ON p.id = d.project_id
         WHERE d.id = ?`
      )
      .get(id) as
      | {
          id: number;
          project_id: number;
          district_scope: ProjectScope;
          project_name: string;
          prefecture: string;
          municipality: string;
          name: string;
          full_name: string;
          loa_uri: string;
          status: DistrictStatus;
          geojson: string;
          center_lat: number;
          center_lng: number;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      return c.json({ error: '街区が見つかりません。' }, 404);
    }

    const exportDistrictScope: ProjectScope =
      row.district_scope === 'municipality' ? 'municipality' : 'district';

    const spotRows = (
      exportDistrictScope === 'municipality'
        ? db
            .prepare(
              `SELECT s.id, s.district_id, s.project_id, s.name, s.address, s.phone, s.url, s.comment, s.lat, s.lng,
                      c.color AS pin_color, c.label AS pin_color_label,
                      s.created_at, s.updated_at
               FROM spots s
               LEFT JOIN project_spot_colors c ON c.id = s.color_id
               WHERE s.project_id = ?
               ORDER BY s.id ASC`
            )
            .all(row.project_id)
        : db
            .prepare(
              `SELECT s.id, s.district_id, s.project_id, s.name, s.address, s.phone, s.url, s.comment, s.lat, s.lng,
                      c.color AS pin_color, c.label AS pin_color_label,
                      s.created_at, s.updated_at
               FROM spots s
               LEFT JOIN project_spot_colors c ON c.id = s.color_id
               WHERE s.district_id = ?
               ORDER BY s.id ASC`
            )
            .all(id)
    ) as unknown as Array<{
      id: number;
      district_id: number;
      project_id: number;
      name: string;
      address: string;
      phone: string;
      url: string;
      comment: string;
      lat: number;
      lng: number;
      pin_color: string | null;
      pin_color_label: string | null;
      created_at: string;
      updated_at: string;
    }>;

    const photoRows = (
      exportDistrictScope === 'municipality'
        ? db
            .prepare(
              `SELECT sp.spot_id, sp.filename
               FROM spot_photos sp
               INNER JOIN spots s ON s.id = sp.spot_id
               WHERE s.project_id = ?
               ORDER BY sp.id ASC`
            )
            .all(row.project_id)
        : db
            .prepare(
              `SELECT sp.spot_id, sp.filename
               FROM spot_photos sp
               INNER JOIN spots s ON s.id = sp.spot_id
               WHERE s.district_id = ?
               ORDER BY sp.id ASC`
            )
            .all(id)
    ) as unknown as Array<{ spot_id: number; filename: string }>;

    const photoFilesBySpot = new Map<number, string[]>();
    for (const p of photoRows) {
      const list = photoFilesBySpot.get(p.spot_id) ?? [];
      list.push(p.filename);
      photoFilesBySpot.set(p.spot_id, list);
    }

    const subRows = db
      .prepare(
        `SELECT id, district_id, project_id, name, full_name, loa_uri, geojson, center_lat, center_lng
         FROM district_subpolygons
         WHERE district_id = ?
         ORDER BY full_name COLLATE NOCASE ASC`
      )
      .all(id) as unknown as Array<{
      id: number;
      district_id: number;
      project_id: number;
      name: string;
      full_name: string;
      loa_uri: string;
      geojson: string;
      center_lat: number;
      center_lng: number;
    }>;

    const collection = buildExportFeatureCollection(
      [
        {
          id: row.id,
          projectId: row.project_id,
          projectName: row.project_name,
          prefecture: row.prefecture,
          municipality: row.municipality,
          name: row.name,
          fullName: row.full_name,
          status: row.status,
          loaUri: row.loa_uri,
          centerLat: row.center_lat,
          centerLng: row.center_lng,
          spotCount: spotRows.length,
          geojson: JSON.parse(row.geojson) as GeoJsonGeometry,
          updatedAt: row.updated_at,
        },
      ],
      spotRows.map((s) => ({
        id: s.id,
        districtId: s.district_id,
        districtName: row.name,
        projectId: s.project_id,
        projectName: row.project_name,
        name: s.name,
        address: s.address ?? '',
        phone: s.phone ?? '',
        url: s.url ?? '',
        comment: s.comment,
        lat: s.lat,
        lng: s.lng,
        color: s.pin_color ?? null,
        colorLabel: s.pin_color_label ?? '',
        photoFilenames: photoFilesBySpot.get(s.id) ?? [],
        createdAt: s.created_at,
        updatedAt: s.updated_at,
      })),
      subRows.map((sd) => ({
        id: sd.id,
        districtId: sd.district_id,
        districtName: row.name,
        projectId: sd.project_id,
        projectName: row.project_name,
        name: sd.name,
        fullName: sd.full_name,
        status: row.status,
        loaUri: sd.loa_uri,
        centerLat: sd.center_lat,
        centerLng: sd.center_lng,
        geojson: JSON.parse(sd.geojson) as GeoJsonGeometry,
      }))
    );

    const json = JSON.stringify(collection, null, 2);
    return c.body(json, 200, {
      'Content-Type': 'application/geo+json; charset=utf-8',
      'Content-Disposition': buildAttachmentHeader(
        `district-${row.id}.geojson`,
        `${row.full_name}.geojson`
      ),
    });
  });

  app.patch('/:id/status', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効な街区IDです。' }, 400);
    }

    const body = (await c.req.json().catch(() => null)) as { status?: string } | null;
    const status = body?.status as DistrictStatus | undefined;

    if (!status || !VALID_STATUSES.has(status)) {
      return c.json({ error: '無効なステータスです。' }, 400);
    }

    const existing = db
      .prepare('SELECT id, project_id FROM districts WHERE id = ?')
      .get(id) as { id: number; project_id: number } | undefined;

    if (!existing) {
      return c.json({ error: '街区が見つかりません。' }, 404);
    }

    db.prepare(
      `UPDATE districts SET status = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(status, id);
    db.prepare(`UPDATE projects SET updated_at = datetime('now') WHERE id = ?`).run(existing.project_id);

    return c.json({ id, status });
  });

  return app;
}
