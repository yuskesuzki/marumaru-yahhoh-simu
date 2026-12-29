import polygonClipping from 'polygon-clipping';
import type { BBox, GeoJsonGeometry } from '../shared/types.js';

type Pair = [number, number];
type Ring = Pair[];
type PolygonCoords = Ring[];
type MultiPolygonCoords = PolygonCoords[];

function toPolygonCoords(raw: number[][][]): PolygonCoords | null {
  const rings: PolygonCoords = [];
  for (const ring of raw) {
    if (!Array.isArray(ring) || ring.length < 3) continue;
    const converted: Ring = [];
    for (const pt of ring) {
      if (
        !Array.isArray(pt) ||
        typeof pt[0] !== 'number' ||
        typeof pt[1] !== 'number' ||
        !Number.isFinite(pt[0]) ||
        !Number.isFinite(pt[1])
      ) {
        return null;
      }
      converted.push([pt[0], pt[1]]);
    }
    if (converted.length >= 3) {
      rings.push(converted);
    }
  }
  return rings.length > 0 ? rings : null;
}

/**
 * MultiPolygon 内の隣接ポリゴンをディゾルブ結合して内部境界線を除去する。
 * 飛地など互いに接しないポリゴンは MultiPolygon として維持する。
 * 変換・結合に失敗した場合は元の geometry を安全に返す。
 */
export function dissolveGeometry(geometry: GeoJsonGeometry): GeoJsonGeometry {
  if (geometry.type !== 'MultiPolygon') {
    return geometry;
  }

  const rawPolys = geometry.coordinates as number[][][][];
  if (!Array.isArray(rawPolys) || rawPolys.length <= 1) {
    if (rawPolys.length === 1) {
      return { type: 'Polygon', coordinates: rawPolys[0] };
    }
    return geometry;
  }

  try {
    const validPolys: MultiPolygonCoords = [];
    for (const p of rawPolys) {
      const converted = toPolygonCoords(p);
      if (converted) validPolys.push(converted);
    }
    if (validPolys.length <= 1) {
      return validPolys.length === 1
        ? { type: 'Polygon', coordinates: validPolys[0] }
        : geometry;
    }

    const [first, ...rest] = validPolys;
    const merged = polygonClipping.union([first], ...rest.map((p) => [p] as MultiPolygonCoords));

    if (!Array.isArray(merged) || merged.length === 0) {
      return geometry;
    }

    if (merged.length === 1) {
      return {
        type: 'Polygon',
        coordinates: merged[0],
      };
    }

    return {
      type: 'MultiPolygon',
      coordinates: merged,
    };
  } catch (err) {
    console.warn('[dissolve] ポリゴン結合をスキップし元形状を使用します:', err);
    return geometry;
  }
}

function toMultiPolygonCoords(geometry: GeoJsonGeometry): MultiPolygonCoords | null {
  if (geometry.type === 'Polygon') {
    const converted = toPolygonCoords(geometry.coordinates as number[][][]);
    return converted ? [converted] : null;
  }
  const rawPolys = geometry.coordinates as number[][][][];
  if (!Array.isArray(rawPolys)) return null;
  const result: MultiPolygonCoords = [];
  for (const p of rawPolys) {
    const converted = toPolygonCoords(p);
    if (converted) result.push(converted);
  }
  return result.length > 0 ? result : null;
}

export function computeRingArea(ring: Array<[number, number]> | number[][]): number {
  let twiceArea = 0;
  for (let i = 0; i < ring.length; i++) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % ring.length];
    twiceArea += p1[0] * p2[1] - p2[0] * p1[1];
  }
  return Math.abs(twiceArea) / 2;
}

export function computeMultiPolygonArea(mp: MultiPolygonCoords): number {
  let sum = 0;
  for (const poly of mp) {
    if (!poly[0]) continue;
    sum += computeRingArea(poly[0]);
    for (let h = 1; h < poly.length; h++) {
      sum -= computeRingArea(poly[h]);
    }
  }
  return Math.max(0, sum);
}

function bboxesIntersect(a: BBox, b: BBox): boolean {
  return !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);
}

/**
 * 対象街区ポリゴンの内部に内包されている別街区ポリゴンを検出し、
 * 街歩き地図表示用に difference 演算でくり抜いたジオメトリを返す（DB は変更しない）。
 */
export function subtractContainedDistricts(
  target: GeoJsonGeometry,
  targetBBox: BBox,
  otherDistricts: Array<{ name: string; geojson: GeoJsonGeometry; bbox: BBox }>
): { geometry: GeoJsonGeometry; excludedNames: string[] } {
  const targetMP = toMultiPolygonCoords(target);
  if (!targetMP) {
    return { geometry: target, excludedNames: [] };
  }

  const targetArea = computeMultiPolygonArea(targetMP);
  if (targetArea <= 0) {
    return { geometry: target, excludedNames: [] };
  }

  const innerMPs: MultiPolygonCoords[] = [];
  const excludedNames: string[] = [];

  for (const other of otherDistricts) {
    if (!bboxesIntersect(targetBBox, other.bbox)) continue;
    const otherMP = toMultiPolygonCoords(other.geojson);
    if (!otherMP) continue;

    const otherArea = computeMultiPolygonArea(otherMP);
    if (otherArea <= 0 || targetArea <= otherArea * 1.1) continue;

    try {
      const inter = polygonClipping.intersection(targetMP, otherMP);
      if (!Array.isArray(inter) || inter.length === 0) continue;
      const interArea = computeMultiPolygonArea(inter);
      if (interArea / otherArea > 0.5) {
        innerMPs.push(otherMP);
        excludedNames.push(other.name);
      }
    } catch (err) {
      console.warn(`[dissolve] 包含判定をスキップ (${other.name}):`, err);
    }
  }

  if (innerMPs.length === 0) {
    return { geometry: target, excludedNames: [] };
  }

  try {
    const diff = polygonClipping.difference(targetMP, ...innerMPs);
    if (!Array.isArray(diff) || diff.length === 0) {
      return { geometry: target, excludedNames: [] };
    }
    const geometry: GeoJsonGeometry =
      diff.length === 1
        ? { type: 'Polygon', coordinates: diff[0] }
        : { type: 'MultiPolygon', coordinates: diff };
    return { geometry, excludedNames };
  } catch (err) {
    console.warn('[dissolve] くり抜き演算に失敗したため元形状を使用します:', err);
    return { geometry: target, excludedNames: [] };
  }
}
