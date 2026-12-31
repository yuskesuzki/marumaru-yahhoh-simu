import fs from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import type {
  BBox,
  DistrictStatus,
  DistrictSummary,
  GeoJsonGeometry,
  MunicipalityMaster,
  PdfGridOption,
  PdfOrientation,
  PdfPaperSize,
  ProjectDetail,
  ProjectLoadStatus,
  ProjectScope,
  ProjectSummary,
  SpotPin,
} from '../../shared/types.js';
import { buildAttachmentHeader, buildExportFeatureCollection } from '../geojson.js';
import {
  ensureProjectDistrictsDissolved,
  isProjectLoading,
  loadProjectDistricts,
  loadProjectMunicipalityPolygon,
  loadProjectSubpolygons,
  reassignMunicipalitySpotsToDistricts,
  type LoaFetcher,
} from '../loa.js';
import { generateProjectMapPdf } from '../pdf.js';
import { ensureProjectSpotColors, replaceProjectSpotColors } from '../spot-colors.js';

interface ProjectRow {
  id: number;
  name: string;
  prefecture: string;
  municipality: string;
  loa_uri: string;
  scope: ProjectScope;
  load_status: ProjectLoadStatus;
  load_total: number;
  load_done: number;
  load_error: string | null;
  created_at: string;
  updated_at: string;
  total_districts: number;
  completed_districts: number;
  selected_districts: number;
  spot_count: number;
}

const MAX_TAGS_PER_PROJECT = 20;
const MAX_TAG_LENGTH = 30;

function normalizeTags(
  raw: unknown
): { ok: true; tags: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'tags は文字列の配列で指定してください。' };
  }
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      return { ok: false, error: 'タグは文字列で指定してください。' };
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (Array.from(trimmed).length > MAX_TAG_LENGTH) {
      return { ok: false, error: `タグは1つあたり${MAX_TAG_LENGTH}文字以内で入力してください。` };
    }
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    tags.push(trimmed);
  }
  if (tags.length > MAX_TAGS_PER_PROJECT) {
    return {
      ok: false,
      error: `タグは1プロジェクトあたり最大${MAX_TAGS_PER_PROJECT}個まで設定できます。`,
    };
  }
  return { ok: true, tags };
}

function getProjectTags(db: DatabaseSync, projectId: number): string[] {
  const rows = db
    .prepare('SELECT tag FROM project_tags WHERE project_id = ? ORDER BY id ASC')
    .all(projectId) as unknown as Array<{ tag: string }>;
  return rows.map((r) => r.tag);
}

function getAllProjectTagsMap(db: DatabaseSync): Map<number, string[]> {
  const rows = db
    .prepare('SELECT project_id, tag FROM project_tags ORDER BY project_id ASC, id ASC')
    .all() as unknown as Array<{ project_id: number; tag: string }>;
  const map = new Map<number, string[]>();
  for (const r of rows) {
    const list = map.get(r.project_id) ?? [];
    list.push(r.tag);
    map.set(r.project_id, list);
  }
  return map;
}

function replaceProjectTags(db: DatabaseSync, projectId: number, tags: string[]): void {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM project_tags WHERE project_id = ?').run(projectId);
    const insert = db.prepare('INSERT INTO project_tags (project_id, tag) VALUES (?, ?)');
    for (const tag of tags) {
      insert.run(projectId, tag);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function mapProjectSummary(row: ProjectRow, tags: string[] = []): ProjectSummary {
  const totalDistricts = Number(row.total_districts ?? 0);
  const completedDistricts = Number(row.completed_districts ?? 0);
  const selectedDistricts = Number(row.selected_districts ?? 0);
  return {
    id: row.id,
    name: row.name,
    prefecture: row.prefecture,
    municipality: row.municipality,
    loaUri: row.loa_uri,
    scope: row.scope === 'municipality' ? 'municipality' : 'district',
    loadStatus: row.load_status,
    loadTotal: row.load_total,
    loadDone: row.load_done,
    loadError: row.load_error,
    totalDistricts,
    completedDistricts,
    selectedDistricts,
    unvisitedDistricts: Math.max(0, totalDistricts - completedDistricts - selectedDistricts),
    spotCount: Number(row.spot_count ?? 0),
    tags,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const PROJECT_SUMMARY_SQL = `
  SELECT
    p.id,
    p.name,
    p.prefecture,
    p.municipality,
    p.loa_uri,
    p.scope,
    p.load_status,
    p.load_total,
    p.load_done,
    p.load_error,
    p.created_at,
    p.updated_at,
    COALESCE((SELECT COUNT(*) FROM districts d WHERE d.project_id = p.id AND d.scope = p.scope), 0) AS total_districts,
    COALESCE((SELECT COUNT(*) FROM districts d WHERE d.project_id = p.id AND d.scope = p.scope AND d.status = 'completed'), 0) AS completed_districts,
    COALESCE((SELECT COUNT(*) FROM districts d WHERE d.project_id = p.id AND d.scope = p.scope AND d.status = 'selected'), 0) AS selected_districts,
    COALESCE((SELECT COUNT(*) FROM spots s WHERE s.project_id = p.id), 0) AS spot_count
  FROM projects p
`;

export async function removePhotoFiles(uploadsDir: string, filenames: string[]): Promise<void> {
  await Promise.all(
    filenames.map(async (filename) => {
      const safe = path.basename(filename);
      if (!safe) return;
      try {
        await fs.unlink(path.join(uploadsDir, safe));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn(`[uploads] ファイル削除失敗: ${safe}`, err);
        }
      }
    })
  );
}

export function createProjectsRoute(opts: {
  db: DatabaseSync;
  municipalities: MunicipalityMaster[];
  uploadsDir: string;
  loaFetcher?: LoaFetcher;
}) {
  const { db, municipalities, uploadsDir, loaFetcher } = opts;
  const muniByUri = new Map(municipalities.map((m) => [m.loaUri, m]));
  const app = new Hono();

  // 一覧取得（新規作成が先頭）
  app.get('/', (c) => {
    const rows = db.prepare(`${PROJECT_SUMMARY_SQL} ORDER BY p.id DESC`).all() as unknown as ProjectRow[];
    const tagsMap = getAllProjectTagsMap(db);
    return c.json({ items: rows.map((row) => mapProjectSummary(row, tagsMap.get(row.id) ?? [])) });
  });

  // プロジェクト作成
  app.post('/', async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      loaUri?: string;
      scope?: string;
      tags?: unknown;
    } | null;
    const loaUri = typeof body?.loaUri === 'string' ? body.loaUri.trim() : '';
    const scope: ProjectScope = body?.scope === 'municipality' ? 'municipality' : 'district';

    let initialTags: string[] = [];
    if (body?.tags !== undefined) {
      const parsedTags = normalizeTags(body.tags);
      if (!parsedTags.ok) {
        return c.json({ error: parsedTags.error }, 400);
      }
      initialTags = parsedTags.tags;
    }

    if (!loaUri) {
      return c.json({ error: '市区町村を選択してください。' }, 400);
    }

    const muni = muniByUri.get(loaUri);
    if (!muni) {
      return c.json({ error: '指定された市区町村が見つかりません。候補一覧から選択してください。' }, 400);
    }

    const existing = db
      .prepare('SELECT id FROM projects WHERE loa_uri = ?')
      .get(muni.loaUri) as { id: number } | undefined;

    if (existing) {
      return c.json(
        {
          error: `「${muni.fullName}」のプロジェクトは既に作成されています。`,
          existingProjectId: existing.id,
        },
        409
      );
    }

    const result = db
      .prepare(
        `INSERT INTO projects (name, prefecture, municipality, loa_uri, scope, load_status, load_total, load_done)
         VALUES (?, ?, ?, ?, ?, 'loading', 0, 0)`
      )
      .run(muni.fullName, muni.prefecture, muni.municipality, muni.loaUri, scope);

    const projectId = Number(result.lastInsertRowid);

    if (initialTags.length > 0) {
      replaceProjectTags(db, projectId, initialTags);
    }

    // バックグラウンドで住所LODからポリゴンを取得開始
    if (scope === 'municipality') {
      void loadProjectMunicipalityPolygon(
        db,
        projectId,
        muni.loaUri,
        muni.municipality,
        muni.fullName,
        loaFetcher
      );
    } else {
      void loadProjectDistricts(db, projectId, muni.loaUri, muni.fullName, loaFetcher);
    }

    const row = db
      .prepare(`${PROJECT_SUMMARY_SQL} WHERE p.id = ?`)
      .get(projectId) as unknown as ProjectRow;

    return c.json({ project: mapProjectSummary(row, initialTags) }, 201);
  });

  // プロジェクト詳細取得（街区ポリゴン＋訪問ピン簡易一覧）
  app.get('/:id', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効なプロジェクトIDです。' }, 400);
    }

    const row = db
      .prepare(`${PROJECT_SUMMARY_SQL} WHERE p.id = ?`)
      .get(id) as unknown as ProjectRow | undefined;

    if (!row) {
      return c.json({ error: 'プロジェクトが見つかりません。' }, 404);
    }

    ensureProjectDistrictsDissolved(db, id);
    if (row.scope === 'district') {
      reassignMunicipalitySpotsToDistricts(db, id);
    }

    const districtRows = db
      .prepare(
        `SELECT id, project_id, name, full_name, loa_uri, status, geojson, center_lat, center_lng, bbox, updated_at
         FROM districts
         WHERE project_id = ? AND scope = ?
         ORDER BY name COLLATE NOCASE ASC`
      )
      .all(id, row.scope) as unknown as Array<{
      id: number;
      project_id: number;
      name: string;
      full_name: string;
      loa_uri: string;
      status: DistrictStatus;
      geojson: string;
      center_lat: number;
      center_lng: number;
      bbox: string;
      updated_at: string;
    }>;

    const spotColors = ensureProjectSpotColors(db, id);

    const spotRows = db
      .prepare(
        `SELECT s.id, s.district_id, s.name, s.lat, s.lng,
                s.color_id, c.color AS pin_color, c.label AS pin_color_label
         FROM spots s
         LEFT JOIN project_spot_colors c ON c.id = s.color_id
         WHERE s.project_id = ?
         ORDER BY s.id ASC`
      )
      .all(id) as unknown as Array<{
      id: number;
      district_id: number;
      name: string;
      lat: number;
      lng: number;
      color_id: number | null;
      pin_color: string | null;
      pin_color_label: string | null;
    }>;

    const allPins: SpotPin[] = spotRows.map((s) => ({
      id: s.id,
      districtId: s.district_id,
      name: s.name,
      lat: s.lat,
      lng: s.lng,
      colorId: s.color_id ?? null,
      color: s.pin_color ?? null,
      colorLabel: s.pin_color_label ?? '',
    }));

    const spotsByDistrict = new Map<number, SpotPin[]>();
    for (const pin of allPins) {
      const list = spotsByDistrict.get(pin.districtId) ?? [];
      list.push(pin);
      spotsByDistrict.set(pin.districtId, list);
    }

    const districts: DistrictSummary[] = districtRows.map((d) => {
      // 市区町村単位モードではプロジェクト内の全訪問地点を統合表示する
      const pins = row.scope === 'municipality' ? allPins : (spotsByDistrict.get(d.id) ?? []);
      return {
        id: d.id,
        projectId: d.project_id,
        name: d.name,
        fullName: d.full_name,
        loaUri: d.loa_uri,
        status: d.status,
        geojson: JSON.parse(d.geojson) as GeoJsonGeometry,
        centerLat: d.center_lat,
        centerLng: d.center_lng,
        bbox: JSON.parse(d.bbox) as BBox,
        spotCount: pins.length,
        spots: pins,
        updatedAt: d.updated_at,
      };
    });

    const detail: ProjectDetail = {
      ...mapProjectSummary(row, getProjectTags(db, id)),
      districts,
      spotColors,
    };

    return c.json(detail);
  });

  // プロジェクトのピン色・ラベル一覧取得（Issue #22）
  app.get('/:id/spot-colors', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効なプロジェクトIDです。' }, 400);
    }

    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(id) as
      | { id: number }
      | undefined;
    if (!project) {
      return c.json({ error: 'プロジェクトが見つかりません。' }, 404);
    }

    return c.json({ items: ensureProjectSpotColors(db, id) });
  });

  // プロジェクトのピン色・ラベル更新（増減・変更・ラベル編集）（Issue #22）
  app.put('/:id/spot-colors', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効なプロジェクトIDです。' }, 400);
    }

    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(id) as
      | { id: number }
      | undefined;
    if (!project) {
      return c.json({ error: 'プロジェクトが見つかりません。' }, 404);
    }

    const body = (await c.req.json().catch(() => null)) as { colors?: unknown } | null;
    const result = replaceProjectSpotColors(db, id, body?.colors);
    if (!result.ok) {
      return c.json({ error: result.error }, 400);
    }

    return c.json({ items: result.colors });
  });

  // 市区町村プロジェクト一式の GeoJSON エクスポート
  app.get('/:id/export/geojson', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効なプロジェクトIDです。' }, 400);
    }

    const project = db
      .prepare('SELECT id, name, prefecture, municipality, scope FROM projects WHERE id = ?')
      .get(id) as
      | { id: number; name: string; prefecture: string; municipality: string; scope: ProjectScope }
      | undefined;

    if (!project) {
      return c.json({ error: 'プロジェクトが見つかりません。' }, 404);
    }

    const districtRows = db
      .prepare(
        `SELECT id, project_id, name, full_name, loa_uri, status, geojson, center_lat, center_lng, updated_at
         FROM districts
         WHERE project_id = ? AND scope = ?
         ORDER BY name COLLATE NOCASE ASC`
      )
      .all(id, project.scope) as unknown as Array<{
      id: number;
      project_id: number;
      name: string;
      full_name: string;
      loa_uri: string;
      status: DistrictStatus;
      geojson: string;
      center_lat: number;
      center_lng: number;
      updated_at: string;
    }>;

    const spotRows = db
      .prepare(
        `SELECT s.id, s.district_id, s.project_id, s.name, s.address, s.phone, s.url, s.comment, s.lat, s.lng,
                c.color AS pin_color, c.label AS pin_color_label,
                s.created_at, s.updated_at
         FROM spots s
         LEFT JOIN project_spot_colors c ON c.id = s.color_id
         WHERE s.project_id = ?
         ORDER BY s.id ASC`
      )
      .all(id) as unknown as Array<{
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

    const photoRows = db
      .prepare(
        `SELECT sp.spot_id, sp.filename
         FROM spot_photos sp
         INNER JOIN spots s ON s.id = sp.spot_id
         WHERE s.project_id = ?
         ORDER BY sp.id ASC`
      )
      .all(id) as unknown as Array<{ spot_id: number; filename: string }>;

    const photoFilesBySpot = new Map<number, string[]>();
    for (const p of photoRows) {
      const list = photoFilesBySpot.get(p.spot_id) ?? [];
      list.push(p.filename);
      photoFilesBySpot.set(p.spot_id, list);
    }

    const spotCountByDistrict = new Map<number, number>();
    const districtNameById = new Map<number, string>();
    const districtStatusById = new Map<number, DistrictStatus>();
    for (const d of districtRows) {
      districtNameById.set(d.id, d.name);
      districtStatusById.set(d.id, d.status);
    }
    for (const s of spotRows) {
      spotCountByDistrict.set(s.district_id, (spotCountByDistrict.get(s.district_id) ?? 0) + 1);
    }

    const subRows = db
      .prepare(
        `SELECT ds.id, ds.district_id, ds.project_id, ds.name, ds.full_name, ds.loa_uri, ds.geojson, ds.center_lat, ds.center_lng
         FROM district_subpolygons ds
         INNER JOIN districts d ON d.id = ds.district_id
         WHERE ds.project_id = ? AND d.scope = ?
         ORDER BY ds.full_name COLLATE NOCASE ASC`
      )
      .all(id, project.scope) as unknown as Array<{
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
      districtRows.map((d) => ({
        id: d.id,
        projectId: d.project_id,
        projectName: project.name,
        prefecture: project.prefecture,
        municipality: project.municipality,
        name: d.name,
        fullName: d.full_name,
        status: d.status,
        loaUri: d.loa_uri,
        centerLat: d.center_lat,
        centerLng: d.center_lng,
        spotCount: spotCountByDistrict.get(d.id) ?? 0,
        geojson: JSON.parse(d.geojson) as GeoJsonGeometry,
        updatedAt: d.updated_at,
      })),
      spotRows.map((s) => ({
        id: s.id,
        districtId: s.district_id,
        districtName: districtNameById.get(s.district_id) ?? '',
        projectId: s.project_id,
        projectName: project.name,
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
        districtName: districtNameById.get(sd.district_id) ?? '',
        projectId: sd.project_id,
        projectName: project.name,
        name: sd.name,
        fullName: sd.full_name,
        status: districtStatusById.get(sd.district_id) ?? 'unvisited',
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
        `project-${project.id}.geojson`,
        `${project.name}.geojson`
      ),
    });
  });

  // 街区表示モードの印刷用 PDF 出力
  app.get('/:id/export/pdf', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効なプロジェクトIDです。' }, 400);
    }

    const project = db
      .prepare('SELECT id, name, scope FROM projects WHERE id = ?')
      .get(id) as { id: number; name: string; scope: ProjectScope } | undefined;
    if (!project) {
      return c.json({ error: 'プロジェクトが見つかりません。' }, 404);
    }

    ensureProjectDistrictsDissolved(db, id);

    const paperSizeRaw = c.req.query('paperSize') ?? 'A4';
    const orientationRaw = c.req.query('orientation') ?? 'auto';
    const gridRaw = c.req.query('grid') ?? 'auto';
    const includeIndexRaw = c.req.query('includeIndex') ?? 'true';

    const paperSize: PdfPaperSize = paperSizeRaw === 'A3' ? 'A3' : 'A4';
    const orientation: PdfOrientation =
      orientationRaw === 'portrait' || orientationRaw === 'landscape' ? orientationRaw : 'auto';
    const grid: PdfGridOption =
      gridRaw === '1x1' || gridRaw === '2x2' || gridRaw === '3x3' || gridRaw === '4x4'
        ? gridRaw
        : 'auto';
    const includeIndex = includeIndexRaw !== 'false' && includeIndexRaw !== '0';

    const districtRows = db
      .prepare(
        `SELECT id, name, status, geojson, center_lat, center_lng, bbox
         FROM districts
         WHERE project_id = ? AND scope = ?
         ORDER BY name COLLATE NOCASE ASC`
      )
      .all(id, project.scope) as unknown as Array<{
      id: number;
      name: string;
      status: DistrictStatus;
      geojson: string;
      center_lat: number;
      center_lng: number;
      bbox: string;
    }>;

    if (districtRows.length === 0) {
      return c.json({ error: '出力できる街区ポリゴンがありません。' }, 400);
    }

    const spotRows = db
      .prepare(
        `SELECT s.id, s.name, s.lat, s.lng, c.color AS pin_color
         FROM spots s
         LEFT JOIN project_spot_colors c ON c.id = s.color_id
         WHERE s.project_id = ?
         ORDER BY s.id ASC`
      )
      .all(id) as unknown as Array<{
      id: number;
      name: string;
      lat: number;
      lng: number;
      pin_color: string | null;
    }>;

    const pdfBuffer = await generateProjectMapPdf({
      projectName: project.name,
      districts: districtRows.map((d) => ({
        id: d.id,
        name: d.name,
        status: d.status,
        geojson: JSON.parse(d.geojson) as GeoJsonGeometry,
        centerLat: d.center_lat,
        centerLng: d.center_lng,
        bbox: JSON.parse(d.bbox) as BBox,
      })),
      spots: spotRows.map((s) => ({
        id: s.id,
        name: s.name,
        lat: s.lat,
        lng: s.lng,
        color: s.pin_color ?? null,
      })),
      options: { paperSize, orientation, grid, includeIndex },
    });

    return c.body(new Uint8Array(pdfBuffer), 200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': buildAttachmentHeader(
        `project-${project.id}-map.pdf`,
        `${project.name}_街区地図.pdf`
      ),
    });
  });

  // 全街区のサブポリゴン（丁目）一括取得を開始
  app.post('/:id/load-subpolygons', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効なプロジェクトIDです。' }, 400);
    }

    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(id) as
      | { id: number }
      | undefined;
    if (!project) {
      return c.json({ error: 'プロジェクトが見つかりません。' }, 404);
    }

    void loadProjectSubpolygons(db, project.id, loaFetcher);
    return c.json({ started: true, projectId: project.id }, 202);
  });

  // プロジェクト作成モード切替（街区単位 ⇔ 市区町村単位、登録済み地物データは維持）
  app.patch('/:id/scope', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効なプロジェクトIDです。' }, 400);
    }

    const body = (await c.req.json().catch(() => null)) as { scope?: unknown } | null;
    const nextScope = body?.scope;
    if (nextScope !== 'district' && nextScope !== 'municipality') {
      return c.json({ error: 'scope は "district" または "municipality" を指定してください。' }, 400);
    }

    const project = db
      .prepare('SELECT id, name, municipality, loa_uri, scope, load_status FROM projects WHERE id = ?')
      .get(id) as
      | {
          id: number;
          name: string;
          municipality: string;
          loa_uri: string;
          scope: ProjectScope;
          load_status: ProjectLoadStatus;
        }
      | undefined;

    if (!project) {
      return c.json({ error: 'プロジェクトが見つかりません。' }, 404);
    }

    if (project.load_status === 'loading' || isProjectLoading(id)) {
      return c.json({ error: 'データ取得中はモードを切り替えられません。完了後にお試しください。' }, 409);
    }

    if (project.scope === nextScope) {
      const currentRow = db
        .prepare(`${PROJECT_SUMMARY_SQL} WHERE p.id = ?`)
        .get(id) as unknown as ProjectRow;
      return c.json({ project: mapProjectSummary(currentRow, getProjectTags(db, id)) });
    }

    const targetCountRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM districts WHERE project_id = ? AND scope = ?')
      .get(id, nextScope) as { cnt: number };

    if (Number(targetCountRow.cnt) > 0) {
      db.prepare(
        `UPDATE projects
         SET scope = ?, load_status = 'ready', load_error = NULL, updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextScope, id);

      if (nextScope === 'district') {
        reassignMunicipalitySpotsToDistricts(db, id);
      }
    } else {
      db.prepare(
        `UPDATE projects
         SET scope = ?, load_status = 'loading', load_total = 0, load_done = 0, load_error = NULL, updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextScope, id);

      if (nextScope === 'municipality') {
        void loadProjectMunicipalityPolygon(
          db,
          project.id,
          project.loa_uri,
          project.municipality,
          project.name,
          loaFetcher
        );
      } else {
        void loadProjectDistricts(db, project.id, project.loa_uri, project.name, loaFetcher);
      }
    }

    const updatedRow = db
      .prepare(`${PROJECT_SUMMARY_SQL} WHERE p.id = ?`)
      .get(id) as unknown as ProjectRow;

    return c.json({ project: mapProjectSummary(updatedRow, getProjectTags(db, id)) });
  });

  // プロジェクトのタグ更新（Issue #21）
  app.patch('/:id/tags', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効なプロジェクトIDです。' }, 400);
    }

    const body = (await c.req.json().catch(() => null)) as { tags?: unknown } | null;
    const parsed = normalizeTags(body?.tags);
    if (!parsed.ok) {
      return c.json({ error: parsed.error }, 400);
    }

    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(id) as
      | { id: number }
      | undefined;
    if (!project) {
      return c.json({ error: 'プロジェクトが見つかりません。' }, 404);
    }

    replaceProjectTags(db, id, parsed.tags);
    db.prepare(`UPDATE projects SET updated_at = datetime('now') WHERE id = ?`).run(id);

    const updatedRow = db
      .prepare(`${PROJECT_SUMMARY_SQL} WHERE p.id = ?`)
      .get(id) as unknown as ProjectRow;

    return c.json({ project: mapProjectSummary(updatedRow, parsed.tags) });
  });

  // 街区データ再取得
  app.post('/:id/reload', (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効なプロジェクトIDです。' }, 400);
    }

    const project = db
      .prepare('SELECT id, name, municipality, loa_uri, scope FROM projects WHERE id = ?')
      .get(id) as
      | { id: number; name: string; municipality: string; loa_uri: string; scope: ProjectScope }
      | undefined;

    if (!project) {
      return c.json({ error: 'プロジェクトが見つかりません。' }, 404);
    }

    db.prepare(
      `UPDATE projects SET load_status = 'loading', load_error = NULL, updated_at = datetime('now') WHERE id = ?`
    ).run(id);

    if (project.scope === 'municipality') {
      void loadProjectMunicipalityPolygon(
        db,
        project.id,
        project.loa_uri,
        project.municipality,
        project.name,
        loaFetcher
      );
    } else {
      void loadProjectDistricts(db, project.id, project.loa_uri, project.name, loaFetcher);
    }

    const row = db
      .prepare(`${PROJECT_SUMMARY_SQL} WHERE p.id = ?`)
      .get(id) as unknown as ProjectRow;

    return c.json({ project: mapProjectSummary(row, getProjectTags(db, id)) });
  });

  // ロケ地リセット
  app.post('/:id/reset', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効なプロジェクトIDです。' }, 400);
    }

    const project = db
      .prepare('SELECT id, scope FROM projects WHERE id = ?')
      .get(id) as { id: number; scope: ProjectScope } | undefined;
    if (!project) {
      return c.json({ error: 'プロジェクトが見つかりません。' }, 404);
    }

    const body = (await c.req.json().catch(() => ({}))) as { deleteSpots?: boolean };
    const deleteSpots = body?.deleteSpots === true;

    let deletedSpots = 0;
    let photoFilenames: string[] = [];

    if (deleteSpots) {
      const photos = db
        .prepare(
          `SELECT sp.filename
           FROM spot_photos sp
           INNER JOIN spots s ON s.id = sp.spot_id
           WHERE s.project_id = ?`
        )
        .all(id) as unknown as Array<{ filename: string }>;
      photoFilenames = photos.map((p) => p.filename);

      const spotDel = db.prepare('DELETE FROM spots WHERE project_id = ?').run(id);
      deletedSpots = Number(spotDel.changes);
    }

    const resetResult = db
      .prepare(
        `UPDATE districts
         SET status = 'unvisited', updated_at = datetime('now')
         WHERE project_id = ? AND scope = ? AND status != 'unvisited'`
      )
      .run(id, project.scope);

    db.prepare(`UPDATE projects SET updated_at = datetime('now') WHERE id = ?`).run(id);

    if (photoFilenames.length > 0) {
      await removePhotoFiles(uploadsDir, photoFilenames);
    }

    return c.json({
      projectId: id,
      resetDistricts: Number(resetResult.changes),
      deletedSpots,
    });
  });

  // プロジェクト削除
  app.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) {
      return c.json({ error: '無効なプロジェクトIDです。' }, 400);
    }

    const project = db.prepare('SELECT id FROM projects WHERE id = ?').get(id) as { id: number } | undefined;
    if (!project) {
      return c.json({ error: 'プロジェクトが見つかりません。' }, 404);
    }

    const photos = db
      .prepare(
        `SELECT sp.filename
         FROM spot_photos sp
         INNER JOIN spots s ON s.id = sp.spot_id
         WHERE s.project_id = ?`
      )
      .all(id) as unknown as Array<{ filename: string }>;

    db.prepare('DELETE FROM projects WHERE id = ?').run(id);

    if (photos.length > 0) {
      await removePhotoFiles(
        uploadsDir,
        photos.map((p) => p.filename)
      );
    }

    return c.json({ deleted: true, id });
  });

  return app;
}
