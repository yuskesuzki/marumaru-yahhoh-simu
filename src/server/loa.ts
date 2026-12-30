import type { DatabaseSync } from 'node:sqlite';
import type {
  BBox,
  DistrictSubpolygon,
  GeoJsonFeature,
  GeoJsonGeometry,
  ProjectScope,
} from '../shared/types.js';
import { dissolveGeometry } from './dissolve.js';
import { pointInBBox, pointInGeometry } from './geo-utils.js';

const LOA_BASE_URL = 'https://uedayou.net/loa/';
const HAS_PART_KEY = 'http://purl.org/dc/terms/hasPart';
const DEFAULT_CONCURRENCY = 6;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_RETRIES = 2;

export interface LoaDistrictRecord {
  loaUri: string;
  municipalityUri: string;
  townName: string;
  fullName: string;
  geojson: GeoJsonGeometry;
  centerLat: number;
  centerLng: number;
  bbox: BBox;
}

export interface LoaFetcher {
  fetchTownUris(municipalityUri: string): Promise<string[]>;
  fetchDistrictGeoJson(townUri: string): Promise<GeoJsonFeature | null>;
  fetchSubAreaUris?(townUri: string): Promise<string[]>;
}

/**
 * ポリゴンの符号付き面積と重心（リング座標 [lng, lat][]）を計算
 */
function ringCentroidAndArea(ring: number[][]): { area: number; lng: number; lat: number } {
  const n = ring.length;
  if (n < 3) {
    const first = ring[0] ?? [0, 0];
    return { area: 0, lng: first[0], lat: first[1] };
  }

  let twiceArea = 0;
  let cx = 0;
  let cy = 0;

  for (let i = 0; i < n; i++) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % n];
    const cross = p1[0] * p2[1] - p2[0] * p1[1];
    twiceArea += cross;
    cx += (p1[0] + p2[0]) * cross;
    cy += (p1[1] + p2[1]) * cross;
  }

  const area = Math.abs(twiceArea) / 2;
  if (Math.abs(twiceArea) < 1e-14) {
    let sumX = 0;
    let sumY = 0;
    for (const p of ring) {
      sumX += p[0];
      sumY += p[1];
    }
    return { area: 0, lng: sumX / n, lat: sumY / n };
  }

  return {
    area,
    lng: cx / (3 * twiceArea),
    lat: cy / (3 * twiceArea),
  };
}

/**
 * 点が多角形（リング）の内側にあるかを Ray Casting 法で判定
 */
function pointInRing(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * 凹多角形でもポリゴン内に収まりやすい視覚的中心（スキャンライン中点法）の簡易算出
 */
function findInteriorPoint(ring: number[][]): { lng: number; lat: number } {
  const c = ringCentroidAndArea(ring);
  if (pointInRing(c.lng, c.lat, ring)) {
    return { lng: c.lng, lat: c.lat };
  }

  // 重心が外に出た場合、bboxの複数水平ライン上で最長の内側区間の中点を採用
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const p of ring) {
    if (p[1] < minLat) minLat = p[1];
    if (p[1] > maxLat) maxLat = p[1];
  }

  let bestLen = -1;
  let bestLng = c.lng;
  let bestLat = c.lat;
  const steps = 11;

  for (let s = 1; s < steps; s++) {
    const y = minLat + ((maxLat - minLat) * s) / steps;
    const xs: number[] = [];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const yi = ring[i][1];
      const yj = ring[j][1];
      if ((yi <= y && yj > y) || (yj <= y && yi > y)) {
        const x = ring[i][0] + ((y - yi) / (yj - yi)) * (ring[j][0] - ring[i][0]);
        xs.push(x);
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const len = xs[k + 1] - xs[k];
      if (len > bestLen) {
        bestLen = len;
        bestLng = (xs[k] + xs[k + 1]) / 2;
        bestLat = y;
      }
    }
  }

  return { lng: bestLng, lat: bestLat };
}

export function computeBBoxAndCenter(geometry: GeoJsonGeometry): {
  bbox: BBox;
  centerLat: number;
  centerLng: number;
} {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  const polygons: number[][][][] =
    geometry.type === 'Polygon'
      ? [geometry.coordinates as number[][][]]
      : (geometry.coordinates as number[][][][]);

  let largestRing: number[][] = [];
  let largestArea = -1;

  for (const poly of polygons) {
    const outer = poly[0];
    if (!outer || outer.length === 0) continue;

    for (const ring of poly) {
      for (const coord of ring) {
        const lng = coord[0];
        const lat = coord[1];
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }

    const { area } = ringCentroidAndArea(outer);
    if (area > largestArea) {
      largestArea = area;
      largestRing = outer;
    }
  }

  if (!Number.isFinite(minLng)) {
    return { bbox: [0, 0, 0, 0], centerLat: 0, centerLng: 0 };
  }

  const center =
    largestRing.length >= 3
      ? findInteriorPoint(largestRing)
      : { lng: (minLng + maxLng) / 2, lat: (minLat + maxLat) / 2 };

  return {
    bbox: [minLng, minLat, maxLng, maxLat],
    centerLat: center.lat,
    centerLng: center.lng,
  };
}

function isValidGeometry(g: unknown): g is GeoJsonGeometry {
  if (!g || typeof g !== 'object') return false;
  const obj = g as { type?: unknown; coordinates?: unknown };
  return (
    (obj.type === 'Polygon' || obj.type === 'MultiPolygon') &&
    Array.isArray(obj.coordinates) &&
    obj.coordinates.length > 0
  );
}

async function fetchWithRetry(url: string, timeoutMs = DEFAULT_TIMEOUT_MS, retries = DEFAULT_RETRIES): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (res.status === 404) {
        return res;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${url}`);
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt <= retries) {
        await new Promise((r) => setTimeout(r, 300 * attempt));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

export const defaultLoaFetcher: LoaFetcher = {
  async fetchTownUris(municipalityUri: string): Promise<string[]> {
    const encoded = municipalityUri.startsWith(LOA_BASE_URL)
      ? `${LOA_BASE_URL}${encodeURIComponent(decodeURIComponent(municipalityUri.slice(LOA_BASE_URL.length)))}.json`
      : `${municipalityUri}.json`;
    const res = await fetchWithRetry(encoded);
    if (!res.ok) {
      throw new Error(`市区町村データの取得に失敗しました (HTTP ${res.status})`);
    }
    const data = (await res.json()) as Record<
      string,
      Record<string, Array<{ type: string; value: string }>>
    >;
    const rootKey = Object.keys(data)[0];
    if (!rootKey) return [];
    const parts = data[rootKey]?.[HAS_PART_KEY] ?? [];
    return parts
      .map((p) => p.value)
      .filter((v): v is string => typeof v === 'string' && v.startsWith(LOA_BASE_URL));
  },

  async fetchSubAreaUris(townUri: string): Promise<string[]> {
    const encoded = townUri.startsWith(LOA_BASE_URL)
      ? `${LOA_BASE_URL}${encodeURIComponent(decodeURIComponent(townUri.slice(LOA_BASE_URL.length)))}.json`
      : `${townUri}.json`;
    const res = await fetchWithRetry(encoded);
    if (res.status === 404) return [];
    if (!res.ok) {
      throw new Error(`サブエリア一覧の取得に失敗しました (HTTP ${res.status})`);
    }
    const data = (await res.json()) as Record<
      string,
      Record<string, Array<{ type: string; value: string }>>
    >;
    const rootKey = Object.keys(data)[0];
    if (!rootKey) return [];
    const parts = data[rootKey]?.[HAS_PART_KEY] ?? [];
    return parts
      .map((p) => p.value)
      .filter((v): v is string => typeof v === 'string' && v.startsWith(LOA_BASE_URL));
  },

  async fetchDistrictGeoJson(townUri: string): Promise<GeoJsonFeature | null> {
    const rawName = decodeURIComponent(townUri.slice(LOA_BASE_URL.length));
    const url = `${LOA_BASE_URL}${encodeURIComponent(rawName)}.geojson`;
    const res = await fetchWithRetry(url);
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = (await res.json()) as GeoJsonFeature;
    if (!json || json.type !== 'Feature' || !isValidGeometry(json.geometry)) {
      return null;
    }
    return json;
  },
};

function deriveTownName(
  feature: GeoJsonFeature | null,
  townUri: string,
  municipalityFullName: string
): { townName: string; fullName: string } {
  const fullNameFromUri = decodeURIComponent(townUri.slice(LOA_BASE_URL.length));
  const props = feature?.properties ?? {};
  const fullName =
    typeof props.notation === 'string' && props.notation.trim()
      ? props.notation.trim()
      : fullNameFromUri;

  let townName = '';
  if (typeof props.town === 'string' && props.town.trim()) {
    townName = props.town.trim();
  } else if (fullName.startsWith(municipalityFullName)) {
    townName = fullName.slice(municipalityFullName.length);
  } else {
    townName = fullName;
  }

  return { townName: townName || fullName, fullName };
}

// 同一プロジェクトの二重ロードを防止
const activeLoads = new Set<number>();

export function isProjectLoading(projectId: number): boolean {
  return activeLoads.has(projectId);
}

export async function loadProjectDistricts(
  db: DatabaseSync,
  projectId: number,
  municipalityUri: string,
  municipalityFullName: string,
  fetcher: LoaFetcher = defaultLoaFetcher
): Promise<void> {
  if (activeLoads.has(projectId)) return;
  activeLoads.add(projectId);

  const updateProjectProgress = db.prepare(`
    UPDATE projects
    SET load_status = ?, load_total = ?, load_done = ?, load_error = ?, updated_at = datetime('now')
    WHERE id = ?
  `);

  const getCacheStmt = db.prepare(`
    SELECT loa_uri, town_name, full_name, geojson, center_lat, center_lng, bbox
    FROM loa_cache
    WHERE loa_uri = ?
  `);

  const upsertCacheStmt = db.prepare(`
    INSERT INTO loa_cache (loa_uri, municipality_uri, town_name, full_name, geojson, center_lat, center_lng, bbox, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(loa_uri) DO UPDATE SET
      town_name = excluded.town_name,
      full_name = excluded.full_name,
      geojson = excluded.geojson,
      center_lat = excluded.center_lat,
      center_lng = excluded.center_lng,
      bbox = excluded.bbox,
      fetched_at = datetime('now')
  `);

  const upsertDistrictStmt = db.prepare(`
    INSERT INTO districts (project_id, name, full_name, loa_uri, scope, status, geojson, center_lat, center_lng, bbox, dissolved, updated_at)
    VALUES (?, ?, ?, ?, 'district', 'unvisited', ?, ?, ?, ?, 1, datetime('now'))
    ON CONFLICT(project_id, loa_uri) DO UPDATE SET
      name = excluded.name,
      full_name = excluded.full_name,
      scope = 'district',
      geojson = excluded.geojson,
      center_lat = excluded.center_lat,
      center_lng = excluded.center_lng,
      bbox = excluded.bbox,
      dissolved = 1
  `);

  const projectExistsStmt = db.prepare(`SELECT id FROM projects WHERE id = ?`);

  try {
    updateProjectProgress.run('loading', 0, 0, null, projectId);

    const townUris = await fetcher.fetchTownUris(municipalityUri);
    if (!projectExistsStmt.get(projectId)) return;

    if (townUris.length === 0) {
      updateProjectProgress.run('error', 0, 0, 'この市区町村の街区データが見つかりませんでした。', projectId);
      return;
    }

    updateProjectProgress.run('loading', townUris.length, 0, null, projectId);

    let done = 0;
    let savedCount = 0;
    let nextIndex = 0;

    const worker = async () => {
      while (nextIndex < townUris.length) {
        const idx = nextIndex++;
        const townUri = townUris[idx];

        // ロード中にプロジェクトが削除されていたら中止
        if (!projectExistsStmt.get(projectId)) {
          return;
        }

        try {
          const cached = getCacheStmt.get(townUri) as
            | {
                loa_uri: string;
                town_name: string;
                full_name: string;
                geojson: string;
                center_lat: number;
                center_lng: number;
                bbox: string;
              }
            | undefined;

          if (cached) {
            let dissolvedStr = cached.geojson;
            let centerLat = cached.center_lat;
            let centerLng = cached.center_lng;
            let bboxStr = cached.bbox;
            try {
              const parsed = JSON.parse(cached.geojson) as GeoJsonGeometry;
              if (parsed.type === 'MultiPolygon') {
                const dissolved = dissolveGeometry(parsed);
                const metrics = computeBBoxAndCenter(dissolved);
                dissolvedStr = JSON.stringify(dissolved);
                centerLat = metrics.centerLat;
                centerLng = metrics.centerLng;
                bboxStr = JSON.stringify(metrics.bbox);
              }
            } catch {
              // キャッシュ値をそのまま利用
            }
            upsertDistrictStmt.run(
              projectId,
              cached.town_name,
              cached.full_name,
              cached.loa_uri,
              dissolvedStr,
              centerLat,
              centerLng,
              bboxStr
            );
            savedCount++;
          } else {
            const feature = await fetcher.fetchDistrictGeoJson(townUri);
            if (feature && projectExistsStmt.get(projectId)) {
              const { townName, fullName } = deriveTownName(feature, townUri, municipalityFullName);
              const dissolvedGeometry = dissolveGeometry(feature.geometry);
              const { bbox, centerLat, centerLng } = computeBBoxAndCenter(dissolvedGeometry);
              const geojsonStr = JSON.stringify(dissolvedGeometry);
              const bboxStr = JSON.stringify(bbox);

              upsertCacheStmt.run(
                townUri,
                municipalityUri,
                townName,
                fullName,
                geojsonStr,
                centerLat,
                centerLng,
                bboxStr
              );

              upsertDistrictStmt.run(
                projectId,
                townName,
                fullName,
                townUri,
                geojsonStr,
                centerLat,
                centerLng,
                bboxStr
              );
              savedCount++;
            }
          }
        } catch (err) {
          console.warn(`[LOA] 街区取得をスキップ: ${townUri}`, err);
        } finally {
          done++;
          if (projectExistsStmt.get(projectId)) {
            updateProjectProgress.run('loading', townUris.length, done, null, projectId);
          }
        }
      }
    };

    const workers = Array.from(
      { length: Math.min(DEFAULT_CONCURRENCY, townUris.length) },
      () => worker()
    );
    await Promise.all(workers);

    if (!projectExistsStmt.get(projectId)) return;

    if (savedCount === 0) {
      updateProjectProgress.run(
        'error',
        townUris.length,
        done,
        '有効な街区ポリゴンを取得できませんでした。再取得をお試しください。',
        projectId
      );
    } else {
      reassignMunicipalitySpotsToDistricts(db, projectId);
      updateProjectProgress.run('ready', townUris.length, done, null, projectId);
    }
  } catch (err) {
    console.error(`[LOA] プロジェクト ${projectId} の街区データ取得に失敗:`, err);
    if (projectExistsStmt.get(projectId)) {
      const message = err instanceof Error ? err.message : '街区データの取得に失敗しました。';
      updateProjectProgress.run('error', 0, 0, message, projectId);
    }
  } finally {
    activeLoads.delete(projectId);
  }
}

/**
 * 親街区配下の URI が「丁目・小字等のサブエリア」であるかを判定する
 * （単なる番地・号・数字のみは除外する）
 */
export function isSubAreaCandidate(parentFullName: string, childFullName: string): boolean {
  const parent = parentFullName.trim();
  const child = childFullName.trim();
  if (!child || child === parent) return false;

  const suffix = child.startsWith(parent) ? child.slice(parent.length).trim() : child;
  if (!suffix) return false;

  // 数字・ハイフンのみ（例: "あかね町1", "12-3"）
  if (/^[0-9０-９\-－]+$/.test(suffix)) return false;
  // 番地・号表記（例: "1番", "12番地", "3号", "100番地1"）
  if (/^[0-9０-９]+(?:番地?|号)/.test(suffix)) return false;
  // 無番地表記
  if (/^無番地/.test(suffix)) return false;

  return true;
}

function readDistrictSubpolygonsFromDb(db: DatabaseSync, districtId: number): DistrictSubpolygon[] {
  const rows = db
    .prepare(
      `SELECT id, district_id, name, full_name, loa_uri, geojson, center_lat, center_lng, bbox
       FROM district_subpolygons
       WHERE district_id = ?
       ORDER BY full_name COLLATE NOCASE ASC`
    )
    .all(districtId) as unknown as Array<{
    id: number;
    district_id: number;
    name: string;
    full_name: string;
    loa_uri: string;
    geojson: string;
    center_lat: number;
    center_lng: number;
    bbox: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    districtId: r.district_id,
    name: r.name,
    fullName: r.full_name,
    loaUri: r.loa_uri,
    geojson: JSON.parse(r.geojson) as GeoJsonGeometry,
    centerLat: r.center_lat,
    centerLng: r.center_lng,
    bbox: JSON.parse(r.bbox) as BBox,
  }));
}

function deriveSubAreaShortName(
  parentFullName: string,
  subFullName: string,
  feature: GeoJsonFeature | null
): string {
  const props = feature?.properties ?? {};
  const chome = typeof props.chome === 'string' && props.chome.trim() ? props.chome.trim() : '';
  const town = typeof props.town === 'string' && props.town.trim() ? props.town.trim() : '';
  if (town && chome) {
    return `${town}${chome}丁目`;
  }
  if (subFullName.startsWith(parentFullName)) {
    const rest = subFullName.slice(parentFullName.length).trim();
    if (rest) return rest;
  }
  return subFullName;
}

const activeSubpolygonLoads = new Map<number, Promise<DistrictSubpolygon[]>>();
const subpolygonProgress = new Map<number, { total: number; done: number }>();
const activeProjectSubpolygonLoads = new Set<number>();

export function getSubpolygonLoadProgress(districtId: number): {
  loading: boolean;
  total: number;
  done: number;
} {
  const prog = subpolygonProgress.get(districtId);
  return {
    loading: activeSubpolygonLoads.has(districtId),
    total: prog?.total ?? 0,
    done: prog?.done ?? 0,
  };
}

/**
 * 「市区町村単位」プロジェクト用に、市区町村自身のポリゴン 1 件のみを取得して districts に保存する。
 */
export async function loadProjectMunicipalityPolygon(
  db: DatabaseSync,
  projectId: number,
  municipalityUri: string,
  municipalityName: string,
  municipalityFullName: string,
  fetcher: LoaFetcher = defaultLoaFetcher
): Promise<void> {
  if (activeLoads.has(projectId)) return;
  activeLoads.add(projectId);

  const updateProjectProgress = db.prepare(`
    UPDATE projects
    SET load_status = ?, load_total = ?, load_done = ?, load_error = ?, updated_at = datetime('now')
    WHERE id = ?
  `);
  const projectExistsStmt = db.prepare('SELECT id FROM projects WHERE id = ?');

  try {
    updateProjectProgress.run('loading', 1, 0, null, projectId);
    const feature = await fetcher.fetchDistrictGeoJson(municipalityUri);
    if (!projectExistsStmt.get(projectId)) return;

    if (!feature) {
      updateProjectProgress.run(
        'error',
        1,
        0,
        'この市区町村のポリゴンデータを取得できませんでした。再取得をお試しください。',
        projectId
      );
      return;
    }

    const dissolvedGeometry = dissolveGeometry(feature.geometry);
    const { bbox, centerLat, centerLng } = computeBBoxAndCenter(dissolvedGeometry);
    db.prepare(`
      INSERT INTO districts
        (project_id, name, full_name, loa_uri, scope, status, geojson, center_lat, center_lng, bbox, dissolved, subpolygons_loaded, updated_at)
      VALUES (?, ?, ?, ?, 'municipality', 'unvisited', ?, ?, ?, ?, 1, 0, datetime('now'))
      ON CONFLICT(project_id, loa_uri) DO UPDATE SET
        name = excluded.name,
        full_name = excluded.full_name,
        scope = 'municipality',
        geojson = excluded.geojson,
        center_lat = excluded.center_lat,
        center_lng = excluded.center_lng,
        bbox = excluded.bbox,
        dissolved = 1
    `).run(
      projectId,
      municipalityName,
      municipalityFullName,
      municipalityUri,
      JSON.stringify(dissolvedGeometry),
      centerLat,
      centerLng,
      JSON.stringify(bbox)
    );

    updateProjectProgress.run('ready', 1, 1, null, projectId);
  } catch (err) {
    console.error(`[LOA] プロジェクト ${projectId} の市区町村ポリゴン取得に失敗:`, err);
    if (projectExistsStmt.get(projectId)) {
      const message = err instanceof Error ? err.message : '市区町村ポリゴンの取得に失敗しました。';
      updateProjectProgress.run('error', 1, 0, message, projectId);
    }
  } finally {
    activeLoads.delete(projectId);
  }
}

function municipalityChomeCacheKey(municipalityUri: string): string {
  return `municipality_chome:${municipalityUri}`;
}

function copySubpolygonsFromCacheIfDone(
  db: DatabaseSync,
  district: { id: number; project_id: number; loa_uri: string },
  cacheKey = district.loa_uri
): DistrictSubpolygon[] | null {
  const parentDone = db
    .prepare('SELECT parent_loa_uri, child_count FROM loa_subpolygon_parent_done WHERE parent_loa_uri = ?')
    .get(cacheKey) as { parent_loa_uri: string; child_count: number } | undefined;
  if (!parentDone) return null;

  const upsertDistrictSub = db.prepare(`
    INSERT INTO district_subpolygons
      (district_id, project_id, name, full_name, loa_uri, geojson, center_lat, center_lng, bbox, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(district_id, loa_uri) DO UPDATE SET
      name = excluded.name,
      full_name = excluded.full_name,
      geojson = excluded.geojson,
      center_lat = excluded.center_lat,
      center_lng = excluded.center_lng,
      bbox = excluded.bbox,
      updated_at = datetime('now')
  `);

  const cachedRows = db
    .prepare(
      `SELECT loa_uri, name, full_name, geojson, center_lat, center_lng, bbox
       FROM loa_subpolygon_cache WHERE parent_loa_uri = ?`
    )
    .all(cacheKey) as unknown as Array<{
    loa_uri: string;
    name: string;
    full_name: string;
    geojson: string;
    center_lat: number;
    center_lng: number;
    bbox: string;
  }>;

  for (const c of cachedRows) {
    upsertDistrictSub.run(
      district.id,
      district.project_id,
      c.name,
      c.full_name,
      c.loa_uri,
      c.geojson,
      c.center_lat,
      c.center_lng,
      c.bbox
    );
  }
  db.prepare('UPDATE districts SET subpolygons_loaded = 1 WHERE id = ?').run(district.id);
  return readDistrictSubpolygonsFromDb(db, district.id);
}

/**
 * 市区町村単位プロジェクトの丁目・街区サブポリゴンを非同期で取得開始する。
 * 既に丁目キャッシュ済みの場合は同期的に即返却し、loading: false とする。
 * 旧町名レベルキャッシュのみが残っている場合は自動で丁目レベルへ再取得する。
 */
export function startMunicipalitySubpolygonsLoad(
  db: DatabaseSync,
  districtId: number,
  fetcher: LoaFetcher = defaultLoaFetcher
): { loading: boolean; total: number; done: number; subpolygons: DistrictSubpolygon[] } {
  const district = db
    .prepare(
      `SELECT id, project_id, loa_uri, subpolygons_loaded
       FROM districts WHERE id = ?`
    )
    .get(districtId) as
    | { id: number; project_id: number; loa_uri: string; subpolygons_loaded: number }
    | undefined;

  if (!district) {
    return { loading: false, total: 0, done: 0, subpolygons: [] };
  }

  const cacheKey = municipalityChomeCacheKey(district.loa_uri);
  const chomeDone = db
    .prepare('SELECT parent_loa_uri FROM loa_subpolygon_parent_done WHERE parent_loa_uri = ?')
    .get(cacheKey) as { parent_loa_uri: string } | undefined;

  if (district.subpolygons_loaded === 1 && chomeDone) {
    const subs = readDistrictSubpolygonsFromDb(db, districtId);
    return { loading: false, total: subs.length, done: subs.length, subpolygons: subs };
  }

  // 旧町名レベルのデータが残っている場合はクリアして丁目レベルへ移行
  if (district.subpolygons_loaded === 1 && !chomeDone && !activeSubpolygonLoads.has(districtId)) {
    db.prepare('DELETE FROM district_subpolygons WHERE district_id = ?').run(districtId);
    db.prepare('UPDATE districts SET subpolygons_loaded = 0 WHERE id = ?').run(districtId);
  }

  if (!activeSubpolygonLoads.has(districtId)) {
    const restored = copySubpolygonsFromCacheIfDone(db, district, cacheKey);
    if (restored) {
      return { loading: false, total: restored.length, done: restored.length, subpolygons: restored };
    }
    void ensureDistrictSubpolygons(db, districtId, fetcher);
  }

  const prog = getSubpolygonLoadProgress(districtId);
  return {
    loading: true,
    total: prog.total,
    done: prog.done,
    subpolygons: readDistrictSubpolygonsFromDb(db, districtId),
  };
}

/**
 * 指定街区配下の個別住所ポリゴンをオンデマンドで取得・キャッシュして返す。
 * - district スコープ: 丁目・小字等（isSubAreaCandidate 適用）
 * - municipality スコープ: 配下の全町名を走査し、丁目・小字ポリゴンがあれば展開、無ければ町名ポリゴンを保存
 * 取得に失敗した場合は subpolygons_loaded を 0 のままにし、空配列を返す。
 */
export async function ensureDistrictSubpolygons(
  db: DatabaseSync,
  districtId: number,
  fetcher: LoaFetcher = defaultLoaFetcher
): Promise<DistrictSubpolygon[]> {
  const inflight = activeSubpolygonLoads.get(districtId);
  if (inflight) return inflight;

  const task = (async (): Promise<DistrictSubpolygon[]> => {
    const district = db
      .prepare(
        `SELECT d.id, d.project_id, p.scope AS project_scope, d.name, d.full_name, d.loa_uri, d.subpolygons_loaded
         FROM districts d
         INNER JOIN projects p ON p.id = d.project_id
         WHERE d.id = ?`
      )
      .get(districtId) as
      | {
          id: number;
          project_id: number;
          project_scope: ProjectScope;
          name: string;
          full_name: string;
          loa_uri: string;
          subpolygons_loaded: number;
        }
      | undefined;

    if (!district) return [];

    const isMunicipalityScope = district.project_scope === 'municipality';
    const cacheKey = isMunicipalityScope
      ? municipalityChomeCacheKey(district.loa_uri)
      : district.loa_uri;

    const chomeDone = isMunicipalityScope
      ? (db
          .prepare('SELECT parent_loa_uri FROM loa_subpolygon_parent_done WHERE parent_loa_uri = ?')
          .get(cacheKey) as { parent_loa_uri: string } | undefined)
      : { parent_loa_uri: cacheKey };

    if (district.subpolygons_loaded === 1 && chomeDone) {
      return readDistrictSubpolygonsFromDb(db, districtId);
    }

    if (isMunicipalityScope && district.subpolygons_loaded === 1 && !chomeDone) {
      db.prepare('DELETE FROM district_subpolygons WHERE district_id = ?').run(districtId);
      db.prepare('UPDATE districts SET subpolygons_loaded = 0 WHERE id = ?').run(districtId);
    }

    const restored = copySubpolygonsFromCacheIfDone(db, district, cacheKey);
    if (restored) return restored;

    const upsertDistrictSub = db.prepare(`
      INSERT INTO district_subpolygons
        (district_id, project_id, name, full_name, loa_uri, geojson, center_lat, center_lng, bbox, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(district_id, loa_uri) DO UPDATE SET
        name = excluded.name,
        full_name = excluded.full_name,
        geojson = excluded.geojson,
        center_lat = excluded.center_lat,
        center_lng = excluded.center_lng,
        bbox = excluded.bbox,
        updated_at = datetime('now')
    `);

    const upsertCacheSub = db.prepare(`
      INSERT INTO loa_subpolygon_cache
        (loa_uri, parent_loa_uri, name, full_name, geojson, center_lat, center_lng, bbox, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(loa_uri) DO UPDATE SET
        name = excluded.name,
        full_name = excluded.full_name,
        geojson = excluded.geojson,
        center_lat = excluded.center_lat,
        center_lng = excluded.center_lng,
        bbox = excluded.bbox,
        fetched_at = datetime('now')
    `);

    const upsertParentDone = db.prepare(`
      INSERT INTO loa_subpolygon_parent_done (parent_loa_uri, child_count, fetched_at)
      VALUES (?, ?, datetime('now'))
      ON CONFLICT(parent_loa_uri) DO UPDATE SET
        child_count = excluded.child_count,
        fetched_at = datetime('now')
    `);

    const getLoaCacheStmt = db.prepare(`
      SELECT loa_uri, town_name, full_name, geojson, center_lat, center_lng, bbox
      FROM loa_cache WHERE loa_uri = ?
    `);

    const upsertLoaCacheStmt = db.prepare(`
      INSERT INTO loa_cache (loa_uri, municipality_uri, town_name, full_name, geojson, center_lat, center_lng, bbox, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(loa_uri) DO UPDATE SET
        town_name = excluded.town_name,
        full_name = excluded.full_name,
        geojson = excluded.geojson,
        center_lat = excluded.center_lat,
        center_lng = excluded.center_lng,
        bbox = excluded.bbox,
        fetched_at = datetime('now')
    `);

    const markLoadedStmt = db.prepare(
      'UPDATE districts SET subpolygons_loaded = 1 WHERE id = ?'
    );
    const getDistrictExists = db.prepare('SELECT id FROM districts WHERE id = ?');
    const fetchSubAreaUris = fetcher.fetchSubAreaUris ?? defaultLoaFetcher.fetchSubAreaUris!;

    try {
      if (isMunicipalityScope) {
        // 市区町村配下の全町名を走査し、各町名配下の丁目・小字ポリゴンを優先展開
        const townUris = await fetcher.fetchTownUris(district.loa_uri);
        subpolygonProgress.set(districtId, { total: townUris.length, done: 0 });

        let totalSavedCount = 0;
        let doneTowns = 0;
        let nextIdx = 0;

        const saveTownFallbackPolygon = async (townUri: string): Promise<number> => {
          const cachedTown = getLoaCacheStmt.get(townUri) as
            | {
                loa_uri: string;
                town_name: string;
                full_name: string;
                geojson: string;
                center_lat: number;
                center_lng: number;
                bbox: string;
              }
            | undefined;

          if (cachedTown) {
            upsertCacheSub.run(
              cachedTown.loa_uri,
              cacheKey,
              cachedTown.town_name,
              cachedTown.full_name,
              cachedTown.geojson,
              cachedTown.center_lat,
              cachedTown.center_lng,
              cachedTown.bbox
            );
            if (getDistrictExists.get(districtId)) {
              upsertDistrictSub.run(
                district.id,
                district.project_id,
                cachedTown.town_name,
                cachedTown.full_name,
                cachedTown.loa_uri,
                cachedTown.geojson,
                cachedTown.center_lat,
                cachedTown.center_lng,
                cachedTown.bbox
              );
              return 1;
            }
            return 0;
          }

          const feature = await fetcher.fetchDistrictGeoJson(townUri);
          if (!feature) return 0;
          const dissolved = dissolveGeometry(feature.geometry);
          const { bbox, centerLat, centerLng } = computeBBoxAndCenter(dissolved);
          const { townName, fullName } = deriveTownName(feature, townUri, district.full_name);
          const geojsonStr = JSON.stringify(dissolved);
          const bboxStr = JSON.stringify(bbox);

          upsertLoaCacheStmt.run(
            townUri,
            district.loa_uri,
            townName,
            fullName,
            geojsonStr,
            centerLat,
            centerLng,
            bboxStr
          );
          upsertCacheSub.run(
            townUri,
            cacheKey,
            townName,
            fullName,
            geojsonStr,
            centerLat,
            centerLng,
            bboxStr
          );
          if (getDistrictExists.get(districtId)) {
            upsertDistrictSub.run(
              district.id,
              district.project_id,
              townName,
              fullName,
              townUri,
              geojsonStr,
              centerLat,
              centerLng,
              bboxStr
            );
            return 1;
          }
          return 0;
        };

        const worker = async () => {
          while (nextIdx < townUris.length) {
            const townUri = townUris[nextIdx++];
            if (!getDistrictExists.get(districtId)) return;

            try {
              // 1. 町名単位のサブポリゴンキャッシュを確認
              const townDone = db
                .prepare(
                  'SELECT parent_loa_uri, child_count FROM loa_subpolygon_parent_done WHERE parent_loa_uri = ?'
                )
                .get(townUri) as { parent_loa_uri: string; child_count: number } | undefined;

              if (townDone) {
                if (townDone.child_count > 0) {
                  const cachedChildren = db
                    .prepare(
                      `SELECT loa_uri, name, full_name, geojson, center_lat, center_lng, bbox
                       FROM loa_subpolygon_cache WHERE parent_loa_uri = ?`
                    )
                    .all(townUri) as unknown as Array<{
                    loa_uri: string;
                    name: string;
                    full_name: string;
                    geojson: string;
                    center_lat: number;
                    center_lng: number;
                    bbox: string;
                  }>;
                  for (const c of cachedChildren) {
                    upsertCacheSub.run(
                      c.loa_uri,
                      cacheKey,
                      c.name,
                      c.full_name,
                      c.geojson,
                      c.center_lat,
                      c.center_lng,
                      c.bbox
                    );
                    if (getDistrictExists.get(districtId)) {
                      upsertDistrictSub.run(
                        district.id,
                        district.project_id,
                        c.name,
                        c.full_name,
                        c.loa_uri,
                        c.geojson,
                        c.center_lat,
                        c.center_lng,
                        c.bbox
                      );
                      totalSavedCount++;
                    }
                  }
                } else {
                  totalSavedCount += await saveTownFallbackPolygon(townUri);
                }
                continue;
              }

              // 2. 住所LODから町名配下の丁目・小字候補を取得
              const townFullName = decodeURIComponent(townUri.slice(LOA_BASE_URL.length));
              const rawChildUris = await fetchSubAreaUris(townUri);
              const subUris = rawChildUris.filter((uri) => {
                const childFullName = decodeURIComponent(uri.slice(LOA_BASE_URL.length));
                return isSubAreaCandidate(townFullName, childFullName);
              });

              if (subUris.length > 0) {
                let savedSubCount = 0;
                for (const subUri of subUris) {
                  if (!getDistrictExists.get(districtId)) return;
                  try {
                    const feature = await fetcher.fetchDistrictGeoJson(subUri);
                    if (!feature) continue;
                    const fullNameFromUri = decodeURIComponent(subUri.slice(LOA_BASE_URL.length));
                    const props = feature.properties ?? {};
                    const fullName =
                      typeof props.notation === 'string' && props.notation.trim()
                        ? props.notation.trim()
                        : fullNameFromUri;
                    // 市区町村プレフィックスを外して「三原台1丁目」形式に揃える
                    const shortName = fullName.startsWith(district.full_name)
                      ? fullName.slice(district.full_name.length).trim() ||
                        deriveSubAreaShortName(townFullName, fullName, feature)
                      : deriveSubAreaShortName(townFullName, fullName, feature);
                    const { bbox, centerLat, centerLng } = computeBBoxAndCenter(feature.geometry);
                    const geojsonStr = JSON.stringify(feature.geometry);
                    const bboxStr = JSON.stringify(bbox);

                    upsertCacheSub.run(
                      subUri,
                      townUri,
                      shortName,
                      fullName,
                      geojsonStr,
                      centerLat,
                      centerLng,
                      bboxStr
                    );
                    upsertCacheSub.run(
                      subUri,
                      cacheKey,
                      shortName,
                      fullName,
                      geojsonStr,
                      centerLat,
                      centerLng,
                      bboxStr
                    );
                    if (getDistrictExists.get(districtId)) {
                      upsertDistrictSub.run(
                        district.id,
                        district.project_id,
                        shortName,
                        fullName,
                        subUri,
                        geojsonStr,
                        centerLat,
                        centerLng,
                        bboxStr
                      );
                      savedSubCount++;
                      totalSavedCount++;
                    }
                  } catch (err) {
                    console.warn(`[LOA] 丁目ポリゴン取得をスキップ: ${subUri}`, err);
                  }
                }

                upsertParentDone.run(townUri, savedSubCount);
                if (savedSubCount === 0) {
                  totalSavedCount += await saveTownFallbackPolygon(townUri);
                }
              } else {
                // 丁目を持たない町名は町名ポリゴン自身を保存
                upsertParentDone.run(townUri, 0);
                totalSavedCount += await saveTownFallbackPolygon(townUri);
              }
            } catch (err) {
              console.warn(`[LOA] 町名配下の丁目展開をスキップ: ${townUri}`, err);
            } finally {
              doneTowns++;
              subpolygonProgress.set(districtId, { total: townUris.length, done: doneTowns });
            }
          }
        };

        if (townUris.length > 0) {
          const workers = Array.from(
            { length: Math.min(DEFAULT_CONCURRENCY, townUris.length) },
            () => worker()
          );
          await Promise.all(workers);
        }

        if (!getDistrictExists.get(districtId)) return [];
        upsertParentDone.run(cacheKey, totalSavedCount);
        markLoadedStmt.run(district.id);
        return readDistrictSubpolygonsFromDb(db, districtId);
      }

      // === district スコープ: 対象町名配下の丁目・小字ポリゴンを取得 ===
      const rawChildUris = await fetchSubAreaUris(district.loa_uri);
      const candidateUris = rawChildUris.filter((uri) => {
        const childFullName = decodeURIComponent(uri.slice(LOA_BASE_URL.length));
        return isSubAreaCandidate(district.full_name, childFullName);
      });

      subpolygonProgress.set(districtId, { total: candidateUris.length, done: 0 });

      let savedCount = 0;
      let doneCount = 0;
      let nextIdx = 0;

      const worker = async () => {
        while (nextIdx < candidateUris.length) {
          const uri = candidateUris[nextIdx++];
          if (!getDistrictExists.get(districtId)) return;

          try {
            const feature = await fetcher.fetchDistrictGeoJson(uri);
            if (!feature) continue;
            const fullNameFromUri = decodeURIComponent(uri.slice(LOA_BASE_URL.length));
            const props = feature.properties ?? {};
            const fullName =
              typeof props.notation === 'string' && props.notation.trim()
                ? props.notation.trim()
                : fullNameFromUri;
            const shortName = deriveSubAreaShortName(district.full_name, fullName, feature);
            const { bbox, centerLat, centerLng } = computeBBoxAndCenter(feature.geometry);
            const geojsonStr = JSON.stringify(feature.geometry);
            const bboxStr = JSON.stringify(bbox);

            upsertCacheSub.run(
              uri,
              district.loa_uri,
              shortName,
              fullName,
              geojsonStr,
              centerLat,
              centerLng,
              bboxStr
            );

            if (getDistrictExists.get(districtId)) {
              upsertDistrictSub.run(
                district.id,
                district.project_id,
                shortName,
                fullName,
                uri,
                geojsonStr,
                centerLat,
                centerLng,
                bboxStr
              );
              savedCount++;
            }
          } catch (err) {
            console.warn(`[LOA] サブポリゴン取得をスキップ: ${uri}`, err);
          } finally {
            doneCount++;
            subpolygonProgress.set(districtId, { total: candidateUris.length, done: doneCount });
          }
        }
      };

      if (candidateUris.length > 0) {
        const workers = Array.from(
          { length: Math.min(DEFAULT_CONCURRENCY, candidateUris.length) },
          () => worker()
        );
        await Promise.all(workers);
      }

      if (!getDistrictExists.get(districtId)) return [];

      upsertParentDone.run(cacheKey, savedCount);
      markLoadedStmt.run(district.id);
      return readDistrictSubpolygonsFromDb(db, districtId);
    } catch (err) {
      console.warn(`[LOA] 街区 ${districtId} (${district.full_name}) のサブポリゴン取得に失敗:`, err);
      return [];
    }
  })();

  activeSubpolygonLoads.set(districtId, task);
  try {
    return await task;
  } finally {
    activeSubpolygonLoads.delete(districtId);
    subpolygonProgress.delete(districtId);
  }
}

export async function loadProjectSubpolygons(
  db: DatabaseSync,
  projectId: number,
  fetcher: LoaFetcher = defaultLoaFetcher
): Promise<void> {
  if (activeProjectSubpolygonLoads.has(projectId)) return;
  activeProjectSubpolygonLoads.add(projectId);
  try {
    const rows = db
      .prepare('SELECT id FROM districts WHERE project_id = ? AND subpolygons_loaded = 0 ORDER BY id ASC')
      .all(projectId) as unknown as Array<{ id: number }>;

    for (const row of rows) {
      await ensureDistrictSubpolygons(db, row.id, fetcher);
    }
  } finally {
    activeProjectSubpolygonLoads.delete(projectId);
  }
}

/**
 * 既存プロジェクトの未ディゾルブ街区ポリゴンを一括ディゾルブ結合して DB に保存する。
 * 処理済みの行は dissolved = 1 になるため2回目以降はコスト 0。
 */
export function ensureProjectDistrictsDissolved(db: DatabaseSync, projectId: number): number {
  const rows = db
    .prepare('SELECT id, geojson FROM districts WHERE project_id = ? AND dissolved = 0')
    .all(projectId) as unknown as Array<{ id: number; geojson: string }>;

  if (rows.length === 0) return 0;

  const updateStmt = db.prepare(`
    UPDATE districts
    SET geojson = ?, center_lat = ?, center_lng = ?, bbox = ?, dissolved = 1
    WHERE id = ?
  `);

  db.exec('BEGIN;');
  try {
    for (const row of rows) {
      const parsed = JSON.parse(row.geojson) as GeoJsonGeometry;
      const dissolved = dissolveGeometry(parsed);
      const { bbox, centerLat, centerLng } = computeBBoxAndCenter(dissolved);
      updateStmt.run(
        JSON.stringify(dissolved),
        centerLat,
        centerLng,
        JSON.stringify(bbox),
        row.id
      );
    }
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  return rows.length;
}

/**
 * 市区町村単位モードで登録された訪問地点（district.scope = 'municipality' に紐づく spots）を、
 * 座標から該当街区（scope = 'district'）へ自動再紐づけする。
 * どの街区にも含まれない場合は重心距離が最小の最寄り街区へ紐づける。
 */
export function reassignMunicipalitySpotsToDistricts(
  db: DatabaseSync,
  projectId: number
): number {
  const orphanSpots = db
    .prepare(
      `SELECT s.id, s.lat, s.lng
       FROM spots s
       INNER JOIN districts d ON d.id = s.district_id
       WHERE s.project_id = ? AND d.scope = 'municipality'`
    )
    .all(projectId) as unknown as Array<{ id: number; lat: number; lng: number }>;

  if (orphanSpots.length === 0) return 0;

  const districtRows = db
    .prepare(
      `SELECT id, geojson, bbox, center_lat, center_lng
       FROM districts
       WHERE project_id = ? AND scope = 'district'`
    )
    .all(projectId) as unknown as Array<{
    id: number;
    geojson: string;
    bbox: string;
    center_lat: number;
    center_lng: number;
  }>;

  if (districtRows.length === 0) return 0;

  const parsedDistricts = districtRows.map((row) => ({
    id: row.id,
    geometry: JSON.parse(row.geojson) as GeoJsonGeometry,
    bbox: JSON.parse(row.bbox) as BBox,
    centerLat: row.center_lat,
    centerLng: row.center_lng,
  }));

  const updateSpot = db.prepare('UPDATE spots SET district_id = ? WHERE id = ?');
  let reassigned = 0;

  for (const spot of orphanSpots) {
    let targetId: number | null = null;

    for (const d of parsedDistricts) {
      if (pointInBBox(spot.lng, spot.lat, d.bbox) && pointInGeometry(spot.lng, spot.lat, d.geometry)) {
        targetId = d.id;
        break;
      }
    }

    if (targetId === null) {
      let bestDistSq = Infinity;
      const cosLat = Math.max(0.2, Math.cos((spot.lat * Math.PI) / 180));
      for (const d of parsedDistricts) {
        const dx = (d.centerLng - spot.lng) * cosLat;
        const dy = d.centerLat - spot.lat;
        const distSq = dx * dx + dy * dy;
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          targetId = d.id;
        }
      }
    }

    if (targetId !== null) {
      updateSpot.run(targetId, spot.id);
      reassigned++;
    }
  }

  return reassigned;
}
