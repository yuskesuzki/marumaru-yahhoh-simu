import polygonClipping from 'polygon-clipping';
import type { GeoJsonGeometry } from '../shared/types.js';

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
