import type { DatabaseSync } from 'node:sqlite';
import { openReverseGeocoder } from '@geolonia/open-reverse-geocoder';
import type { BBox, GeoJsonGeometry, ReverseGeocodeResult } from '../shared/types.js';

export type ExternalReverseGeocoder = (
  lat: number,
  lng: number
) => Promise<ReverseGeocodeResult | null>;

/**
 * Ray Casting 法による点・リング包含判定（リング座標は [lng, lat][]）
 */
export function pointInRing(lng: number, lat: number, ring: number[][]): boolean {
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
 * GeoJSON Polygon / MultiPolygon に対する点包含判定（穴リング除外対応）
 */
export function pointInGeometry(lng: number, lat: number, geometry: GeoJsonGeometry): boolean {
  const polygons: number[][][][] =
    geometry.type === 'Polygon'
      ? [geometry.coordinates as number[][][]]
      : (geometry.coordinates as number[][][][]);

  for (const poly of polygons) {
    const outer = poly[0];
    if (!outer || outer.length < 3) continue;
    if (!pointInRing(lng, lat, outer)) continue;

    let inHole = false;
    for (let h = 1; h < poly.length; h++) {
      const hole = poly[h];
      if (hole && hole.length >= 3 && pointInRing(lng, lat, hole)) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

function pointInBBox(lng: number, lat: number, bbox: BBox): boolean {
  return lng >= bbox[0] && lng <= bbox[2] && lat >= bbox[1] && lat <= bbox[3];
}

interface DistrictPolygonRow {
  prefecture: string;
  municipality: string;
  town_name: string;
  full_name: string;
  geojson: string;
  bbox: string;
}

function matchRows(rows: DistrictPolygonRow[], lat: number, lng: number): ReverseGeocodeResult | null {
  for (const row of rows) {
    let bbox: BBox;
    try {
      bbox = JSON.parse(row.bbox) as BBox;
    } catch {
      continue;
    }
    if (!Array.isArray(bbox) || bbox.length !== 4) continue;
    if (!pointInBBox(lng, lat, bbox)) continue;

    let geometry: GeoJsonGeometry;
    try {
      geometry = JSON.parse(row.geojson) as GeoJsonGeometry;
    } catch {
      continue;
    }
    if (pointInGeometry(lng, lat, geometry)) {
      return {
        address: row.full_name,
        prefecture: row.prefecture,
        municipality: row.municipality,
        town: row.town_name,
        source: 'polygon',
      };
    }
  }
  return null;
}

function derivePrefAndMuniFromCache(
  fullName: string,
  townName: string
): { prefecture: string; municipality: string } {
  const withoutTown =
    townName && fullName.endsWith(townName) ? fullName.slice(0, fullName.length - townName.length) : fullName;
  const prefMatch = withoutTown.match(/^(北海道|東京都|(?:京都|大阪)府|.{2,3}県)(.*)$/);
  if (prefMatch) {
    return {
      prefecture: prefMatch[1],
      municipality: prefMatch[2],
    };
  }
  return { prefecture: '', municipality: withoutTown };
}

/**
 * SQLite に保持している街区ポリゴン（districts -> loa_cache）から住所を特定する
 */
export function findAddressFromPolygons(
  db: DatabaseSync,
  lat: number,
  lng: number,
  projectId?: number
): ReverseGeocodeResult | null {
  // 1. projectId が指定されている場合はそのプロジェクトの街区を優先検索
  if (projectId !== undefined && Number.isInteger(projectId) && projectId > 0) {
    const projectRows = db
      .prepare(
        `SELECT p.prefecture, p.municipality, d.name AS town_name, d.full_name, d.geojson, d.bbox
         FROM districts d
         INNER JOIN projects p ON p.id = d.project_id
         WHERE d.project_id = ?`
      )
      .all(projectId) as unknown as DistrictPolygonRow[];
    const hit = matchRows(projectRows, lat, lng);
    if (hit) return hit;
  }

  // 2. 全プロジェクトの街区ポリゴンを検索
  const allDistrictRows =
    projectId !== undefined && Number.isInteger(projectId) && projectId > 0
      ? (db
          .prepare(
            `SELECT p.prefecture, p.municipality, d.name AS town_name, d.full_name, d.geojson, d.bbox
             FROM districts d
             INNER JOIN projects p ON p.id = d.project_id
             WHERE d.project_id != ?`
          )
          .all(projectId) as unknown as DistrictPolygonRow[])
      : (db
          .prepare(
            `SELECT p.prefecture, p.municipality, d.name AS town_name, d.full_name, d.geojson, d.bbox
             FROM districts d
             INNER JOIN projects p ON p.id = d.project_id`
          )
          .all() as unknown as DistrictPolygonRow[]);

  const districtHit = matchRows(allDistrictRows, lat, lng);
  if (districtHit) return districtHit;

  // 3. loa_cache のポリゴンを検索
  const cacheRows = db
    .prepare('SELECT town_name, full_name, geojson, bbox FROM loa_cache')
    .all() as unknown as Array<{
    town_name: string;
    full_name: string;
    geojson: string;
    bbox: string;
  }>;

  for (const row of cacheRows) {
    let bbox: BBox;
    try {
      bbox = JSON.parse(row.bbox) as BBox;
    } catch {
      continue;
    }
    if (!Array.isArray(bbox) || bbox.length !== 4) continue;
    if (!pointInBBox(lng, lat, bbox)) continue;

    let geometry: GeoJsonGeometry;
    try {
      geometry = JSON.parse(row.geojson) as GeoJsonGeometry;
    } catch {
      continue;
    }
    if (pointInGeometry(lng, lat, geometry)) {
      const { prefecture, municipality } = derivePrefAndMuniFromCache(row.full_name, row.town_name);
      return {
        address: row.full_name,
        prefecture,
        municipality,
        town: row.town_name,
        source: 'polygon',
      };
    }
  }

  return null;
}

/**
 * @geolonia/open-reverse-geocoder を用いた外部逆ジオコーディング（都道府県＋市区町村）
 * 注意: 引数は [lng, lat] の順
 */
export const defaultExternalReverseGeocoder: ExternalReverseGeocoder = async (lat, lng) => {
  try {
    const res = await openReverseGeocoder([lng, lat]);
    const prefecture = (res?.prefecture ?? '').trim();
    const city = (res?.city ?? '').trim();
    const address = `${prefecture}${city}`;
    if (!address) return null;
    return {
      address,
      prefecture,
      municipality: city,
      town: '',
      source: 'open-reverse-geocoder',
    };
  } catch (err) {
    console.warn('[reverse-geocode] open-reverse-geocoder failed:', err);
    return null;
  }
};

export async function reverseGeocode(
  db: DatabaseSync,
  lat: number,
  lng: number,
  options?: {
    projectId?: number;
    externalGeocoder?: ExternalReverseGeocoder;
  }
): Promise<ReverseGeocodeResult | null> {
  const fromPolygon = findAddressFromPolygons(db, lat, lng, options?.projectId);
  if (fromPolygon) return fromPolygon;

  const external = options?.externalGeocoder ?? defaultExternalReverseGeocoder;
  return external(lat, lng);
}
