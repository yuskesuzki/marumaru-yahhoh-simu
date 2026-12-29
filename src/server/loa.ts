import type { DatabaseSync } from 'node:sqlite';
import type { BBox, DistrictSubpolygon, GeoJsonFeature, GeoJsonGeometry } from '../shared/types.js';
import { dissolveGeometry } from './dissolve.js';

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
    INSERT INTO districts (project_id, name, full_name, loa_uri, status, geojson, center_lat, center_lng, bbox, dissolved, updated_at)
    VALUES (?, ?, ?, ?, 'unvisited', ?, ?, ?, ?, 1, datetime('now'))
    ON CONFLICT(project_id, loa_uri) DO UPDATE SET
      name = excluded.name,
      full_name = excluded.full_name,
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
const activeProjectSubpolygonLoads = new Set<number>();

/**
 * 指定街区配下の個別住所ポリゴン（丁目・小字等）をオンデマンドで取得・キャッシュして返す。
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
        `SELECT id, project_id, name, full_name, loa_uri, subpolygons_loaded
         FROM districts WHERE id = ?`
      )
      .get(districtId) as
      | {
          id: number;
          project_id: number;
          name: string;
          full_name: string;
          loa_uri: string;
          subpolygons_loaded: number;
        }
      | undefined;

    if (!district) return [];
    if (district.subpolygons_loaded === 1) {
      return readDistrictSubpolygonsFromDb(db, districtId);
    }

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

    const markLoadedStmt = db.prepare(
      'UPDATE districts SET subpolygons_loaded = 1 WHERE id = ?'
    );

    // 1. 親URIのサブポリゴン取得済みキャッシュを確認
    const parentDone = db
      .prepare('SELECT parent_loa_uri, child_count FROM loa_subpolygon_parent_done WHERE parent_loa_uri = ?')
      .get(district.loa_uri) as { parent_loa_uri: string; child_count: number } | undefined;

    if (parentDone) {
      const cachedRows = db
        .prepare(
          `SELECT loa_uri, name, full_name, geojson, center_lat, center_lng, bbox
           FROM loa_subpolygon_cache WHERE parent_loa_uri = ?`
        )
        .all(district.loa_uri) as unknown as Array<{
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
      markLoadedStmt.run(district.id);
      return readDistrictSubpolygonsFromDb(db, districtId);
    }

    // 2. 住所LODから配下 URI を取得
    const fetchSubAreaUris = fetcher.fetchSubAreaUris ?? defaultLoaFetcher.fetchSubAreaUris!;
    try {
      const rawChildUris = await fetchSubAreaUris(district.loa_uri);
      const candidateUris = rawChildUris.filter((uri) => {
        const childFullName = decodeURIComponent(uri.slice(LOA_BASE_URL.length));
        return isSubAreaCandidate(district.full_name, childFullName);
      });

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

      const getDistrictExists = db.prepare('SELECT id FROM districts WHERE id = ?');
      let savedCount = 0;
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

      db.prepare(
        `INSERT INTO loa_subpolygon_parent_done (parent_loa_uri, child_count, fetched_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(parent_loa_uri) DO UPDATE SET
           child_count = excluded.child_count,
           fetched_at = datetime('now')`
      ).run(district.loa_uri, savedCount);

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
