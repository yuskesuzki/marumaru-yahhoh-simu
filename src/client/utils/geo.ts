import type { BBox, DistrictSummary, GeoJsonGeometry } from '../../shared/types';

export interface SvgProjection {
  width: number;
  height: number;
  project(lng: number, lat: number): [number, number];
}

export function computeOverallBBox(districts: DistrictSummary[]): BBox | null {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  for (const d of districts) {
    const [bMinLng, bMinLat, bMaxLng, bMaxLat] = d.bbox;
    if (!Number.isFinite(bMinLng) || !Number.isFinite(bMinLat)) continue;
    if (bMinLng < minLng) minLng = bMinLng;
    if (bMinLat < minLat) minLat = bMinLat;
    if (bMaxLng > maxLng) maxLng = bMaxLng;
    if (bMaxLat > maxLat) maxLat = bMaxLat;
  }

  if (!Number.isFinite(minLng)) return null;
  return [minLng, minLat, maxLng, maxLat];
}

/**
 * 緯度による経度方向の縮尺補正 (cos(lat)) を行い、SVG の viewBox 座標へ投影
 */
export function createSvgProjection(bbox: BBox, maxWidth = 1000, maxHeight = 1000, padding = 44): SvgProjection {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  const centerLat = (minLat + maxLat) / 2;
  const cosLat = Math.max(0.2, Math.cos((centerLat * Math.PI) / 180));

  const spanX = Math.max((maxLng - minLng) * cosLat, 1e-6);
  const spanY = Math.max(maxLat - minLat, 1e-6);

  const availW = maxWidth - padding * 2;
  const availH = maxHeight - padding * 2;
  const scale = Math.min(availW / spanX, availH / spanY);

  const width = spanX * scale + padding * 2;
  const height = spanY * scale + padding * 2;

  return {
    width,
    height,
    project(lng: number, lat: number): [number, number] {
      const x = padding + (lng - minLng) * cosLat * scale;
      const y = padding + (maxLat - lat) * scale;
      return [x, y];
    },
  };
}

export function geometryToSvgPath(geometry: GeoJsonGeometry, projection: SvgProjection): string {
  const polygons: number[][][][] =
    geometry.type === 'Polygon'
      ? [geometry.coordinates as number[][][]]
      : (geometry.coordinates as number[][][][]);

  const parts: string[] = [];

  for (const poly of polygons) {
    for (const ring of poly) {
      if (ring.length < 2) continue;
      const cmds: string[] = [];
      for (let i = 0; i < ring.length; i++) {
        const [x, y] = projection.project(ring[i][0], ring[i][1]);
        cmds.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`);
      }
      cmds.push('Z');
      parts.push(cmds.join(''));
    }
  }

  return parts.join('');
}

export function computeDistrictPixelSize(bbox: BBox, projection: SvgProjection): number {
  const [x1, y1] = projection.project(bbox[0], bbox[3]);
  const [x2, y2] = projection.project(bbox[2], bbox[1]);
  return Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
}
