export type DistrictStatus = 'unvisited' | 'selected' | 'completed';

export type ProjectScope = 'district' | 'municipality';

export type ProjectLoadStatus = 'loading' | 'ready' | 'error';

export type BBox = [number, number, number, number]; // [minLng, minLat, maxLng, maxLat]

export interface MunicipalityMaster {
  prefecture: string;
  municipality: string;
  fullName: string;
  loaUri: string;
}

export interface GeoJsonGeometry {
  type: 'Polygon' | 'MultiPolygon';
  coordinates: number[][][] | number[][][][];
}

export interface GeoJsonFeature {
  type: 'Feature';
  geometry: GeoJsonGeometry;
  properties?: Record<string, unknown>;
}

export interface SpotPhoto {
  id: number;
  spotId: number;
  filename: string;
  url: string;
  originalName: string;
  mimeType: string;
  createdAt: string;
}

export interface SpotColor {
  id: number;
  projectId: number;
  color: string;
  label: string;
  sortOrder: number;
}

export interface SpotPin {
  id: number;
  districtId: number;
  name: string;
  lat: number;
  lng: number;
  colorId: number | null;
  color: string | null;
  colorLabel: string;
}

export interface SpotItem {
  id: number;
  districtId: number;
  projectId: number;
  name: string;
  address: string;
  phone: string;
  url: string;
  comment: string;
  lat: number;
  lng: number;
  colorId: number | null;
  color: string | null;
  colorLabel: string;
  createdAt: string;
  updatedAt: string;
  photos: SpotPhoto[];
}

export interface ProjectSummary {
  id: number;
  name: string;
  prefecture: string;
  municipality: string;
  loaUri: string;
  scope: ProjectScope;
  loadStatus: ProjectLoadStatus;
  loadTotal: number;
  loadDone: number;
  loadError: string | null;
  totalDistricts: number;
  completedDistricts: number;
  selectedDistricts: number;
  unvisitedDistricts: number;
  spotCount: number;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface DistrictSummary {
  id: number;
  projectId: number;
  name: string;
  fullName: string;
  loaUri: string;
  status: DistrictStatus;
  geojson: GeoJsonGeometry;
  centerLat: number;
  centerLng: number;
  bbox: BBox;
  spotCount: number;
  spots: SpotPin[];
  updatedAt: string;
}

export interface ProjectDetail extends ProjectSummary {
  districts: DistrictSummary[];
  spotColors: SpotColor[];
}

export interface DistrictSubpolygon {
  id: number;
  districtId: number;
  name: string;
  fullName: string;
  loaUri: string;
  geojson: GeoJsonGeometry;
  centerLat: number;
  centerLng: number;
  bbox: BBox;
}

export interface DistrictDetail {
  id: number;
  projectId: number;
  projectName: string;
  projectScope: ProjectScope;
  prefecture: string;
  municipality: string;
  name: string;
  fullName: string;
  loaUri: string;
  status: DistrictStatus;
  geojson: GeoJsonGeometry;
  centerLat: number;
  centerLng: number;
  bbox: BBox;
  spots: SpotItem[];
  spotColors: SpotColor[];
  subpolygons: DistrictSubpolygon[];
  subpolygonsLoading: boolean;
  subpolygonsTotal: number;
  subpolygonsDone: number;
  excludedDistrictNames: string[];
  updatedAt: string;
}

export interface CreateProjectResponse {
  project: ProjectSummary;
}

export interface CreateProjectConflictResponse {
  error: string;
  existingProjectId: number;
}

export interface ResetProjectResponse {
  projectId: number;
  resetDistricts: number;
  deletedSpots: number;
}

export interface ReverseGeocodeResult {
  address: string;
  prefecture: string;
  municipality: string;
  town: string;
  source: 'polygon' | 'open-reverse-geocoder';
}

export type PdfPaperSize = 'A4' | 'A3';
export type PdfOrientation = 'auto' | 'portrait' | 'landscape';
export type PdfGridOption = 'auto' | '1x1' | '2x2' | '3x3' | '4x4';

export interface PdfExportOptions {
  paperSize: PdfPaperSize;
  orientation: PdfOrientation;
  grid: PdfGridOption;
  includeIndex: boolean;
}
