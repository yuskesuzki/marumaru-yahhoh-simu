import type { DistrictStatus, GeoJsonGeometry } from '../shared/types.js';

export interface ExportDistrictInput {
  id: number;
  projectId: number;
  projectName: string;
  prefecture: string;
  municipality: string;
  name: string;
  fullName: string;
  status: DistrictStatus;
  loaUri: string;
  centerLat: number;
  centerLng: number;
  spotCount: number;
  geojson: GeoJsonGeometry;
  updatedAt: string;
}

export interface ExportSubdistrictInput {
  id: number;
  districtId: number;
  districtName: string;
  projectId: number;
  projectName: string;
  name: string;
  fullName: string;
  status: DistrictStatus;
  loaUri: string;
  centerLat: number;
  centerLng: number;
  geojson: GeoJsonGeometry;
}

export interface ExportSpotInput {
  id: number;
  districtId: number;
  districtName: string;
  projectId: number;
  projectName: string;
  name: string;
  address: string;
  phone: string;
  url: string;
  comment: string;
  lat: number;
  lng: number;
  color?: string | null;
  colorLabel?: string;
  photoFilenames: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ExportFeature {
  type: 'Feature';
  id: string;
  geometry: GeoJsonGeometry | { type: 'Point'; coordinates: [number, number] };
  properties: Record<string, string | number | null>;
}

export interface ExportFeatureCollection {
  type: 'FeatureCollection';
  features: ExportFeature[];
}

const STATUS_LABEL: Record<DistrictStatus, string> = {
  unvisited: '未ロケ',
  selected: 'ロケ地決定済',
  completed: 'ロケ完了',
};

export function buildExportFeatureCollection(
  districts: ExportDistrictInput[],
  spots: ExportSpotInput[],
  subdistricts: ExportSubdistrictInput[] = []
): ExportFeatureCollection {
  const districtFeatures: ExportFeature[] = districts.map((d) => ({
    type: 'Feature',
    id: `district-${d.id}`,
    geometry: d.geojson,
    properties: {
      featureType: 'district',
      districtId: d.id,
      projectId: d.projectId,
      projectName: d.projectName,
      prefecture: d.prefecture,
      municipality: d.municipality,
      name: d.name,
      fullName: d.fullName,
      status: d.status,
      statusLabel: STATUS_LABEL[d.status] ?? d.status,
      loaUri: d.loaUri,
      centerLat: d.centerLat,
      centerLng: d.centerLng,
      spotCount: d.spotCount,
      updatedAt: d.updatedAt,
    },
  }));

  const subdistrictFeatures: ExportFeature[] = subdistricts.map((sd) => ({
    type: 'Feature',
    id: `subdistrict-${sd.id}`,
    geometry: sd.geojson,
    properties: {
      featureType: 'subdistrict',
      subdistrictId: sd.id,
      districtId: sd.districtId,
      districtName: sd.districtName,
      projectId: sd.projectId,
      projectName: sd.projectName,
      name: sd.name,
      fullName: sd.fullName,
      status: sd.status,
      statusLabel: STATUS_LABEL[sd.status] ?? sd.status,
      loaUri: sd.loaUri,
      centerLat: sd.centerLat,
      centerLng: sd.centerLng,
    },
  }));

  const spotFeatures: ExportFeature[] = spots.map((s) => ({
    type: 'Feature',
    id: `spot-${s.id}`,
    geometry: {
      type: 'Point',
      coordinates: [s.lng, s.lat],
    },
    properties: {
      featureType: 'spot',
      spotId: s.id,
      districtId: s.districtId,
      districtName: s.districtName,
      projectId: s.projectId,
      projectName: s.projectName,
      name: s.name,
      address: s.address,
      phone: s.phone,
      url: s.url,
      comment: s.comment,
      color: s.color ?? null,
      colorLabel: s.colorLabel ?? '',
      photoCount: s.photoFilenames.length,
      photoFiles: s.photoFilenames.join(','),
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    },
  }));

  return {
    type: 'FeatureCollection',
    features: [...districtFeatures, ...subdistrictFeatures, ...spotFeatures],
  };
}

/**
 * 日本語ファイル名を安全に含めるための Content-Disposition ヘッダー値を生成
 */
export function buildAttachmentHeader(asciiFallback: string, utf8Filename: string): string {
  const safeAscii = asciiFallback.replace(/[^a-zA-Z0-9._-]/g, '_');
  const encodedUtf8 = encodeURIComponent(utf8Filename).replace(
    /['()*]/g,
    (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase()
  );
  return `attachment; filename="${safeAscii}"; filename*=UTF-8''${encodedUtf8}`;
}
