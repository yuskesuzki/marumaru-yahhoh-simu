import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import maplibregl, { type Map as MapLibreMap, type Marker, type StyleSpecification } from 'maplibre-gl';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Crosshair,
  Download,
  Flag,
  Loader2,
  Lock,
  MapPin,
  Move,
  Palette,
  PlayCircle,
  Search,
  Settings2,
  Target,
  Undo2,
  X,
} from 'lucide-react';
import type { DistrictDetail, DistrictStatus, SpotColor, SpotItem } from '../../shared/types';
import { api } from '../api/client';
import { SpotColorsDialog } from '../components/SpotColorsDialog';
import { SpotDialog } from '../components/SpotDialog';
import { SpotListFloatTable } from '../components/SpotListFloatTable';
import { useToast } from '../components/Toast';
import { geocodeAddress } from '../utils/geocoder';

type BaseMapId = 'osm' | 'gsi-std' | 'gsi-pale' | 'gsi-photo';

const BASE_MAPS: Array<{ id: BaseMapId; label: string }> = [
  { id: 'osm', label: 'OpenStreetMap' },
  { id: 'gsi-std', label: '地理院地図（標準）' },
  { id: 'gsi-pale', label: '地理院地図（淡色）' },
  { id: 'gsi-photo', label: '地理院地図（写真）' },
];

function createCombinedMapStyle(initialBaseMap: BaseMapId): StyleSpecification {
  const vis = (id: BaseMapId) => (id === initialBaseMap ? 'visible' : 'none');

  return {
    version: 8,
    sources: {
      osm: {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        attribution: '© OpenStreetMap contributors',
        maxzoom: 19,
      },
      'gsi-std': {
        type: 'raster',
        tiles: ['https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png'],
        tileSize: 256,
        attribution: '© 国土地理院',
        maxzoom: 18,
      },
      'gsi-pale': {
        type: 'raster',
        tiles: ['https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png'],
        tileSize: 256,
        attribution: '© 国土地理院',
        maxzoom: 18,
      },
      'gsi-photo': {
        type: 'raster',
        tiles: ['https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg'],
        tileSize: 256,
        attribution: '© 国土地理院',
        maxzoom: 18,
      },
    },
    layers: [
      { id: 'layer-osm', type: 'raster', source: 'osm', layout: { visibility: vis('osm') } },
      { id: 'layer-gsi-std', type: 'raster', source: 'gsi-std', layout: { visibility: vis('gsi-std') } },
      { id: 'layer-gsi-pale', type: 'raster', source: 'gsi-pale', layout: { visibility: vis('gsi-pale') } },
      { id: 'layer-gsi-photo', type: 'raster', source: 'gsi-photo', layout: { visibility: vis('gsi-photo') } },
    ],
  };
}

function createPinElement(
  label: string,
  variant: 'saved' | 'temp' | 'moving',
  isSelected = false,
  pinColor?: string | null
): HTMLElement {
  const wrapper = document.createElement('button');
  wrapper.type = 'button';
  wrapper.className = `group relative flex flex-col items-center focus:outline-none ${
    variant === 'moving' ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
  }`;
  wrapper.setAttribute('aria-label', label);

  const color =
    variant === 'saved'
      ? (pinColor ?? '#ea580c')
      : variant === 'temp'
        ? (pinColor ?? '#2563eb')
        : '#2563eb';
  const highlightedSaved = variant === 'saved' && isSelected;
  const labelClasses = highlightedSaved
    ? 'rounded-md bg-orange-50 px-1.5 py-0.5 text-[11px] font-extrabold text-orange-950 shadow-md border-2 border-orange-500'
    : 'rounded-md bg-white/95 px-1.5 py-0.5 text-[11px] font-bold text-slate-900 shadow border border-slate-200';
  wrapper.innerHTML = `
    <span style="transform-origin: bottom center; transition: transform 150ms;" class="block ${
      variant === 'moving'
        ? 'scale-110'
        : highlightedSaved
          ? 'scale-125'
          : 'group-hover:scale-110'
    }">
      <svg width="32" height="40" viewBox="0 0 32 40" fill="none" xmlns="http://www.w3.org/2000/svg" style="filter: drop-shadow(0 2px ${
        highlightedSaved ? '8px rgba(234,88,12,0.5)' : '4px rgba(0,0,0,0.35)'
      });">
        <path d="M16 38C16 38 4 24.5 4 14.5C4 7.87 9.37 2.5 16 2.5C22.63 2.5 28 7.87 28 14.5C28 24.5 16 38 16 38Z" fill="${color}" stroke="#FFFFFF" stroke-width="${
          highlightedSaved ? '3' : '2.5'
        }"/>
        <circle cx="16" cy="14.5" r="5" fill="#FFFFFF"/>
      </svg>
    </span>
    ${
      variant === 'saved'
        ? `<span style="position:absolute; top:38px; white-space:nowrap; max-width:140px; overflow:hidden; text-overflow:ellipsis;" class="${labelClasses}">${escapeHtml(label)}</span>`
        : variant === 'moving'
          ? `<span style="position:absolute; top:40px; white-space:nowrap;" class="rounded-md bg-blue-600 px-1.5 py-0.5 text-[10px] font-bold text-white shadow">移動中</span>`
          : ''
    }
  `;
  return wrapper;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function districtPolygonColors(status: DistrictStatus): { fill: string; line: string } {
  if (status === 'completed') {
    return { fill: '#22c55e', line: '#15803d' };
  }
  if (status === 'selected') {
    return { fill: '#ef4444', line: '#b91c1c' };
  }
  return { fill: '#f97316', line: '#c2410c' };
}

interface MovingState {
  spot: SpotItem;
  lat: number;
  lng: number;
  saving: boolean;
}

export function WalkMapPage() {
  const { projectId, districtId } = useParams<{ projectId: string; districtId: string }>();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const numericDistrictId = Number(districtId);
  const numericProjectId = Number(projectId);

  const [district, setDistrict] = useState<DistrictDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [baseMap, setBaseMap] = useState<BaseMapId>('osm');
  const [statusUpdating, setStatusUpdating] = useState(false);
  const [locating, setLocating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [mapZoom, setMapZoom] = useState(15);
  const [viewportTick, setViewportTick] = useState(0);

  // Issue #1: 住所ジオコーディング
  const [searchAddress, setSearchAddress] = useState('');
  const [geocoding, setGeocoding] = useState(false);

  // Issue #2: ピン位置微調整モード
  const [movingState, setMovingState] = useState<MovingState | null>(null);

  // Issue #19: 一覧テーブル選択中の訪問地点ID
  const [selectedSpotId, setSelectedSpotId] = useState<number | null>(null);

  // Issue #22: ピン色選択・色/ラベル設定ダイアログ
  const [selectedColorId, setSelectedColorId] = useState<number | null>(null);
  const [colorDialogOpen, setColorDialogOpen] = useState(false);

  // ダイアログ状態
  const [dialogState, setDialogState] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    lat: number;
    lng: number;
    initialAddress: string;
    initialColorId: number | null;
    spot: SpotItem | null;
  }>({
    open: false,
    mode: 'create',
    lat: 0,
    lng: 0,
    initialAddress: '',
    initialColorId: null,
    spot: null,
  });

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const mapReadyRef = useRef(false);
  const spotMarkersRef = useRef<Marker[]>([]);
  const subLabelMarkersRef = useRef<Marker[]>([]);
  const tempMarkerRef = useRef<Marker | null>(null);
  const movingMarkerRef = useRef<Marker | null>(null);
  const userMarkerRef = useRef<Marker | null>(null);
  const statusRef = useRef<DistrictStatus>('unvisited');
  const movingStateRef = useRef<MovingState | null>(null);
  const selectedColorIdRef = useRef<number | null>(null);
  const spotColorsRef = useRef<SpotColor[]>([]);

  const isCompleted = district?.status === 'completed';

  useEffect(() => {
    if (district) {
      statusRef.current = district.status;
      spotColorsRef.current = district.spotColors;
      setSelectedColorId((prev) => {
        if (prev !== null && !district.spotColors.some((c) => c.id === prev)) {
          return null;
        }
        return prev;
      });
    }
  }, [district]);

  useEffect(() => {
    selectedColorIdRef.current = selectedColorId;
  }, [selectedColorId]);

  useEffect(() => {
    movingStateRef.current = movingState;
  }, [movingState]);

  const fetchDistrict = useCallback(async (silent = false) => {
    if (!Number.isInteger(numericDistrictId) || numericDistrictId <= 0) {
      setError('無効な街区IDです。');
      setLoading(false);
      return;
    }
    try {
      const data = await api.getDistrict(numericDistrictId);
      setDistrict(data);
      setError(null);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : '街区データの取得に失敗しました。');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [numericDistrictId]);

  useEffect(() => {
    void fetchDistrict();
  }, [fetchDistrict]);

  // 市区町村単位プロジェクトで街区（町名）ポリゴンを非同期取得中の間は進捗ポーリング
  useEffect(() => {
    if (!district?.subpolygonsLoading) return;
    const timer = window.setInterval(() => {
      void fetchDistrict(true);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [district?.subpolygonsLoading, fetchDistrict]);

  // 街区ポリゴンを常に塗りつぶし、個別住所ポリゴン（丁目・小字等）がある場合は境界線を重ねて描画
  // （丁目を持たない飛び地ポリゴンも親街区の塗りつぶしで漏れなく表示する）
  const syncPolygonLayer = useCallback((map: MapLibreMap, data: DistrictDetail) => {
    const featureCollection = {
      type: 'FeatureCollection' as const,
      features: [
        {
          type: 'Feature' as const,
          geometry: data.geojson,
          properties: { name: data.name },
        },
      ],
    };

    const subFeatureCollection = {
      type: 'FeatureCollection' as const,
      features: data.subpolygons.map((sd) => ({
        type: 'Feature' as const,
        geometry: sd.geojson,
        properties: { name: sd.name, fullName: sd.fullName },
      })),
    };

    const colors = districtPolygonColors(data.status);

    const source = map.getSource('district-polygon') as maplibregl.GeoJSONSource | undefined;
    if (source) {
      source.setData(featureCollection as GeoJSON.GeoJSON);
      map.setPaintProperty('district-fill', 'fill-color', colors.fill);
      map.setPaintProperty('district-fill', 'fill-opacity', 0.2);
      map.setPaintProperty('district-outline', 'line-color', colors.line);
    } else {
      map.addSource('district-polygon', {
        type: 'geojson',
        data: featureCollection as GeoJSON.GeoJSON,
      });
      map.addLayer({
        id: 'district-fill',
        type: 'fill',
        source: 'district-polygon',
        paint: {
          'fill-color': colors.fill,
          'fill-opacity': 0.2,
        },
      });
      map.addLayer({
        id: 'district-outline',
        type: 'line',
        source: 'district-polygon',
        paint: {
          'line-color': colors.line,
          'line-width': 3.5,
          'line-opacity': 0.92,
        },
      });
    }

    // 住所ごとの個別ポリゴン（丁目・小字等）の境界線レイヤー（塗りつぶしは親レイヤーに統一）
    const subSource = map.getSource('district-subpolygons') as maplibregl.GeoJSONSource | undefined;
    if (subSource) {
      subSource.setData(subFeatureCollection as GeoJSON.GeoJSON);
      map.setPaintProperty('district-sub-outline', 'line-color', colors.line);
    } else {
      map.addSource('district-subpolygons', {
        type: 'geojson',
        data: subFeatureCollection as GeoJSON.GeoJSON,
      });
      map.addLayer(
        {
          id: 'district-sub-outline',
          type: 'line',
          source: 'district-subpolygons',
          paint: {
            'line-color': colors.line,
            'line-width': 1.8,
            'line-dasharray': [3, 2],
            'line-opacity': 0.88,
          },
        },
        'district-outline'
      );
    }
  }, []);

  const placeTempMarker = useCallback((map: MapLibreMap, lng: number, lat: number, pinColor?: string | null) => {
    tempMarkerRef.current?.remove();
    tempMarkerRef.current = new maplibregl.Marker({
      element: createPinElement('新しい訪問地点', 'temp', false, pinColor),
      anchor: 'bottom',
    })
      .setLngLat([lng, lat])
      .addTo(map);
  }, []);

  // MapLibre 初期化（1回のみ）
  useEffect(() => {
    if (!district || !mapContainerRef.current || mapRef.current) return;

    const [minLng, minLat, maxLng, maxLat] = district.bbox;
    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: createCombinedMapStyle('osm'),
      center: [district.centerLng, district.centerLat],
      zoom: 15,
      attributionControl: { compact: true },
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');
    mapRef.current = map;

    map.on('load', () => {
      mapReadyRef.current = true;
      syncPolygonLayer(map, district);
      setMapZoom(map.getZoom());

      if (Number.isFinite(minLng) && Number.isFinite(minLat) && (maxLng > minLng || maxLat > minLat)) {
        map.fitBounds(
          [
            [minLng, minLat],
            [maxLng, maxLat],
          ],
          { padding: 48, maxZoom: 17, duration: 0 }
        );
        setMapZoom(map.getZoom());
      }
    });

    map.on('zoomend', () => {
      setMapZoom(map.getZoom());
    });

    map.on('moveend', () => {
      setMapZoom(map.getZoom());
      setViewportTick((t) => t + 1);
    });

    map.on('click', (e) => {
      // 既存ピン上のクリックは Marker 側のイベントで処理するため無視
      const target = e.originalEvent.target as HTMLElement | null;
      if (target?.closest('.maplibregl-marker')) return;

      const { lng, lat } = e.lngLat;

      // 移動モード中は新規登録せず、移動用マーカーの位置を更新
      const currentMoving = movingStateRef.current;
      if (currentMoving) {
        if (currentMoving.saving) return;
        movingMarkerRef.current?.setLngLat([lng, lat]);
        setMovingState((prev) => (prev ? { ...prev, lat, lng } : null));
        return;
      }

      if (statusRef.current === 'completed') {
        showToast('ロケ完了済みのため新規登録はできません。「ロケ再開」を押してください。', 'info');
        return;
      }

      const currentColorId = selectedColorIdRef.current;
      const currentColor =
        spotColorsRef.current.find((c) => c.id === currentColorId)?.color ?? '#ea580c';
      placeTempMarker(map, lng, lat, currentColor);
      setDialogState({
        open: true,
        mode: 'create',
        lat,
        lng,
        initialAddress: '',
        initialColorId: currentColorId,
        spot: null,
      });
    });

    return () => {
      tempMarkerRef.current?.remove();
      tempMarkerRef.current = null;
      movingMarkerRef.current?.remove();
      movingMarkerRef.current = null;
      userMarkerRef.current?.remove();
      userMarkerRef.current = null;
      spotMarkersRef.current.forEach((m) => m.remove());
      spotMarkersRef.current = [];
      subLabelMarkersRef.current.forEach((m) => m.remove());
      subLabelMarkersRef.current = [];
      mapReadyRef.current = false;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(district)]);

  // 街区データ更新時のポリゴン色更新 & 丁目ラベルマーカー同期
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current || !district) return;
    syncPolygonLayer(map, district);
  }, [district, syncPolygonLayer]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !district) return;

    subLabelMarkersRef.current.forEach((m) => m.remove());
    subLabelMarkersRef.current = [];

    if (district.subpolygons.length === 0) return;
    // ポリゴン数が多い市区町村単位プロジェクトではズームアウト時の密集・負荷を抑える
    if (district.subpolygons.length > 50 && mapZoom < 14) return;
    if (district.subpolygons.length > 20 && mapZoom < 13.5) return;

    const bounds = map.getBounds();
    const visibleSubs =
      district.subpolygons.length > 20
        ? district.subpolygons.filter((sd) => bounds.contains([sd.centerLng, sd.centerLat]))
        : district.subpolygons;

    subLabelMarkersRef.current = visibleSubs.map((sd) => {
      const shortLabel = sd.name.startsWith(district.name)
        ? sd.name.slice(district.name.length) || sd.name
        : sd.name;
      const el = document.createElement('div');
      el.className =
        'pointer-events-none select-none rounded-md border border-white/90 bg-white/80 px-1.5 py-0.5 text-[11px] font-bold text-slate-800 shadow-sm backdrop-blur-[1px]';
      el.textContent = shortLabel;
      return new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([sd.centerLng, sd.centerLat])
        .addTo(map);
    });
  }, [district, mapZoom, viewportTick]);

  // 背景地図切替（setStyle を使わず visibility 切替でポリゴン消失を防止）
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current) return;
    for (const bm of BASE_MAPS) {
      const layerId = `layer-${bm.id}`;
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(layerId, 'visibility', bm.id === baseMap ? 'visible' : 'none');
      }
    }
  }, [baseMap]);

  // 訪問地点ピンの同期（移動中のピンは除外）
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !district) return;

    const movingSpotId = movingState?.spot.id ?? null;

    spotMarkersRef.current.forEach((m) => m.remove());
    spotMarkersRef.current = district.spots
      .filter((spot) => spot.id !== movingSpotId)
      .map((spot) => {
        const isSelected = spot.id === selectedSpotId;
        const el = createPinElement(spot.name, 'saved', isSelected, spot.color);
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          if (movingStateRef.current) return;
          setSelectedSpotId(spot.id);
          tempMarkerRef.current?.remove();
          tempMarkerRef.current = null;
          setDialogState({
            open: true,
            mode: 'edit',
            lat: spot.lat,
            lng: spot.lng,
            initialAddress: '',
            initialColorId: spot.colorId,
            spot,
          });
        });

        const marker = new maplibregl.Marker({ element: el, anchor: 'bottom' })
          .setLngLat([spot.lng, spot.lat])
          .addTo(map);
        marker.getElement().style.zIndex = isSelected ? '10' : '';
        return marker;
      });
  }, [district, movingState?.spot.id, selectedSpotId]);

  // 移動モード用マーカーの管理
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!movingState) {
      movingMarkerRef.current?.remove();
      movingMarkerRef.current = null;
      return;
    }

    if (!movingMarkerRef.current) {
      const el = createPinElement(`${movingState.spot.name}（移動中）`, 'moving');
      const marker = new maplibregl.Marker({
        element: el,
        anchor: 'bottom',
        draggable: true,
      })
        .setLngLat([movingState.lng, movingState.lat])
        .addTo(map);

      marker.on('dragend', () => {
        const lngLat = marker.getLngLat();
        setMovingState((prev) =>
          prev ? { ...prev, lat: lngLat.lat, lng: lngLat.lng } : null
        );
      });

      movingMarkerRef.current = marker;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movingState?.spot.id]);

  const handleCloseDialog = () => {
    tempMarkerRef.current?.remove();
    tempMarkerRef.current = null;
    setDialogState((prev) => ({ ...prev, open: false }));
  };

  const handleSaveSpot = async (formData: FormData) => {
    if (!district) return;
    if (dialogState.mode === 'create') {
      const created = await api.createSpot(district.id, formData);
      setDistrict((prev) => (prev ? { ...prev, spots: [...prev.spots, created] } : prev));
      showToast(`「${created.name}」を記録しました`, 'success');
    } else if (dialogState.spot) {
      const updated = await api.updateSpot(dialogState.spot.id, formData);
      setDistrict((prev) =>
        prev
          ? {
              ...prev,
              spots: prev.spots.map((s) => (s.id === updated.id ? updated : s)),
            }
          : prev
      );
      showToast(`「${updated.name}」を更新しました`, 'success');
    }
    handleCloseDialog();
  };

  const handleDeleteSpot = async (spotId: number) => {
    await api.deleteSpot(spotId);
    setDistrict((prev) =>
      prev ? { ...prev, spots: prev.spots.filter((s) => s.id !== spotId) } : prev
    );
    setSelectedSpotId((prev) => (prev === spotId ? null : prev));
    showToast('訪問地点を削除しました', 'success');
    handleCloseDialog();
  };

  // Issue #19: 一覧テーブル行クリックで該当訪問地点へ地図の中心を移動
  const handleFocusSpot = useCallback((spot: SpotItem) => {
    setSelectedSpotId(spot.id);
    const map = mapRef.current;
    if (!map) return;
    map.flyTo({
      center: [spot.lng, spot.lat],
      zoom: Math.max(map.getZoom(), 16),
      essential: true,
    });
  }, []);

  // Issue #2: 編集ダイアログから位置微調整モードに入る
  const handleStartMove = (spot: SpotItem) => {
    tempMarkerRef.current?.remove();
    tempMarkerRef.current = null;
    setDialogState((prev) => ({ ...prev, open: false }));
    setMovingState({
      spot,
      lat: spot.lat,
      lng: spot.lng,
      saving: false,
    });
    mapRef.current?.flyTo({
      center: [spot.lng, spot.lat],
      zoom: Math.max(mapRef.current.getZoom(), 17),
      essential: true,
    });
  };

  const handleCancelMove = () => {
    if (movingState?.saving) return;
    movingMarkerRef.current?.remove();
    movingMarkerRef.current = null;
    setMovingState(null);
  };

  const handleConfirmMove = async () => {
    if (!movingState || movingState.saving) return;
    setMovingState((prev) => (prev ? { ...prev, saving: true } : null));
    try {
      const updated = await api.updateSpotLocation(
        movingState.spot.id,
        movingState.lat,
        movingState.lng
      );
      setDistrict((prev) =>
        prev
          ? {
              ...prev,
              spots: prev.spots.map((s) => (s.id === updated.id ? updated : s)),
            }
          : prev
      );
      movingMarkerRef.current?.remove();
      movingMarkerRef.current = null;
      setMovingState(null);
      showToast(`「${updated.name}」の位置を更新しました`, 'success');
    } catch (err) {
      setMovingState((prev) => (prev ? { ...prev, saving: false } : null));
      showToast(err instanceof Error ? err.message : '位置の更新に失敗しました', 'error');
    }
  };

  // Issue #1: 住所ジオコーディング検索
  const handleGeocodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const map = mapRef.current;
    if (!district || !map || geocoding) return;

    if (isCompleted) {
      showToast('ロケ完了済みのため新規登録はできません。「ロケ再開」を押してください。', 'info');
      return;
    }
    if (movingState) {
      showToast('先にピンの位置微調整を確定またはキャンセルしてください。', 'info');
      return;
    }

    const query = searchAddress.trim();
    if (!query) {
      showToast('検索する住所を入力してください。', 'info');
      return;
    }

    setGeocoding(true);
    try {
      const result = await geocodeAddress(query, `${district.prefecture}${district.municipality}`);
      map.flyTo({
        center: [result.lng, result.lat],
        zoom: Math.max(map.getZoom(), 17),
        essential: true,
      });
      const currentColor =
        district.spotColors.find((c) => c.id === selectedColorId)?.color ?? '#ea580c';
      placeTempMarker(map, result.lng, result.lat, currentColor);
      setDialogState({
        open: true,
        mode: 'create',
        lat: result.lat,
        lng: result.lng,
        initialAddress: query,
        initialColorId: selectedColorId,
        spot: null,
      });
      showToast('住所の位置にピンを立てました', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ジオコーディングに失敗しました', 'error');
    } finally {
      setGeocoding(false);
    }
  };

  // Issue #4: GeoJSON エクスポート
  const handleExportGeoJson = async () => {
    if (!district || exporting) return;
    setExporting(true);
    try {
      await api.downloadDistrictGeoJson(district.id, `${district.fullName}.geojson`);
      showToast(`「${district.fullName}」のGeoJSONを出力しました`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'GeoJSON出力に失敗しました', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleToggleComplete = async () => {
    if (!district || statusUpdating) return;
    if (movingState) {
      showToast('先にピンの位置微調整を確定またはキャンセルしてください。', 'info');
      return;
    }
    const nextStatus: DistrictStatus = district.status === 'completed' ? 'selected' : 'completed';
    setStatusUpdating(true);
    try {
      await api.updateDistrictStatus(district.id, nextStatus);
      setDistrict((prev) => (prev ? { ...prev, status: nextStatus } : prev));
      showToast(
        nextStatus === 'completed'
          ? `「${district.name}」をロケ完了にしました！`
          : `「${district.name}」のロケを再開しました`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ステータス更新に失敗しました', 'error');
    } finally {
      setStatusUpdating(false);
    }
  };

  // Issue #6: ロケ決定済みを取り消して未ロケに戻す
  const handleCancelSelected = async () => {
    if (!district || district.status !== 'selected' || statusUpdating) return;
    if (movingState) {
      showToast('先にピンの位置微調整を確定またはキャンセルしてください。', 'info');
      return;
    }
    setStatusUpdating(true);
    try {
      await api.updateDistrictStatus(district.id, 'unvisited');
      setDistrict((prev) => (prev ? { ...prev, status: 'unvisited' } : prev));
      showToast(`「${district.name}」のロケ決定を取り消しました`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '決定取消に失敗しました', 'error');
    } finally {
      setStatusUpdating(false);
    }
  };

  // Issue #6: 未ロケ街区を手動で「ロケ決定」状態にする
  const handleMarkSelected = async () => {
    if (!district || district.status !== 'unvisited' || statusUpdating) return;
    if (movingState) {
      showToast('先にピンの位置微調整を確定またはキャンセルしてください。', 'info');
      return;
    }
    setStatusUpdating(true);
    try {
      await api.updateDistrictStatus(district.id, 'selected');
      setDistrict((prev) => (prev ? { ...prev, status: 'selected' } : prev));
      showToast(`「${district.name}」をロケ地に決定しました`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ロケ決定に失敗しました', 'error');
    } finally {
      setStatusUpdating(false);
    }
  };

  const handleLocateMe = () => {
    const map = mapRef.current;
    if (!map) return;

    if (!navigator.geolocation) {
      showToast('このブラウザでは現在位置の取得に対応していません。', 'error');
      return;
    }

    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const { longitude, latitude } = pos.coords;

        if (!userMarkerRef.current) {
          const el = document.createElement('div');
          el.className = 'user-location-marker';
          el.title = '現在位置';
          userMarkerRef.current = new maplibregl.Marker({ element: el, anchor: 'center' })
            .setLngLat([longitude, latitude])
            .addTo(map);
        } else {
          userMarkerRef.current.setLngLat([longitude, latitude]);
        }

        map.flyTo({
          center: [longitude, latitude],
          zoom: Math.max(map.getZoom(), 16),
          essential: true,
        });
      },
      (err) => {
        setLocating(false);
        const isInsecure = !window.isSecureContext;
        if (isInsecure) {
          showToast(
            '現在位置の取得には HTTPS 接続または localhost が必要です。',
            'error'
          );
        } else if (err.code === err.PERMISSION_DENIED) {
          showToast('位置情報の利用が許可されていません。ブラウザの設定を確認してください。', 'error');
        } else {
          showToast('現在位置を取得できませんでした。時間をおいて再度お試しください。', 'error');
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
    );
  };

  const spotCountByColorId = useMemo(() => {
    const map = new Map<number, number>();
    if (!district) return map;
    for (const s of district.spots) {
      if (s.colorId !== null) {
        map.set(s.colorId, (map.get(s.colorId) ?? 0) + 1);
      }
    }
    return map;
  }, [district]);

  const handleSaveSpotColors = async (
    nextColors: Array<{ id?: number; color: string; label: string }>
  ) => {
    if (!district) return;
    await api.updateProjectSpotColors(district.projectId, nextColors);
    await fetchDistrict(true);
    showToast('ピンの色・ラベル設定を保存しました', 'success');
  };

  const handleFitDistrict = () => {
    const map = mapRef.current;
    if (!map || !district) return;
    const [minLng, minLat, maxLng, maxLat] = district.bbox;
    map.fitBounds(
      [
        [minLng, minLat],
        [maxLng, maxLat],
      ],
      { padding: 48, maxZoom: 17 }
    );
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-50 text-sm text-slate-600">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-orange-500" />
        街歩き地図を読み込んでいます...
      </div>
    );
  }

  if (error || !district) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 bg-slate-50 p-6 text-center">
        <AlertCircle className="h-10 w-10 text-red-500" />
        <p className="text-sm font-bold text-slate-800">{error ?? '街区が見つかりません。'}</p>
        <button
          type="button"
          onClick={() => navigate(`/projects/${numericProjectId}`)}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-orange-500 px-4 text-sm font-bold text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          街区地図へ戻る
        </button>
      </div>
    );
  }

  const statusBadge =
    district.status === 'completed'
      ? { label: 'ロケ完了', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' }
      : district.status === 'selected'
        ? { label: 'ロケ地決定済', cls: 'bg-red-100 text-red-800 border-red-200' }
        : { label: '未ロケ', cls: 'bg-slate-100 text-slate-700 border-slate-200' };

  return (
    <div className="flex h-full flex-col bg-slate-100">
      {/* ヘッダー */}
      <header className="z-20 shrink-0 border-b border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between gap-2 px-3 py-2.5 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => navigate(`/projects/${district.projectId}`)}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
              aria-label="街区表示モードへ戻る"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-base font-black text-slate-900 sm:text-lg">
                  {district.name}
                </h1>
                <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${statusBadge.cls}`}>
                  {statusBadge.label}
                </span>
              </div>
              <p className="truncate text-[11px] font-medium text-slate-500">
                {district.projectName}
                {district.subpolygons.length > 0 ? ` ・ ${district.subpolygons.length}区分` : ''}
                {district.excludedDistrictNames.length > 0
                  ? ` ・ ${district.excludedDistrictNames.join('・')}をくり抜き表示`
                  : ''}
                {` ・ 訪問地点 ${district.spots.length} 件`}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {/* GeoJSON エクスポートボタン */}
            <button
              type="button"
              onClick={handleExportGeoJson}
              disabled={exporting}
              className="inline-flex h-9 items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-50 sm:px-3"
              aria-label="街区データをGeoJSONで出力"
              title="街区データをGeoJSONでエクスポート"
            >
              {exporting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              <span className="hidden sm:inline">GeoJSON</span>
            </button>

            {/* Issue #6: 未ロケ街区を手動でロケ決定にするボタン（unvisited 時のみ） */}
            {district.status === 'unvisited' && (
              <button
                type="button"
                onClick={handleMarkSelected}
                disabled={statusUpdating}
                className="inline-flex h-9 items-center gap-1 rounded-xl bg-red-500 px-2.5 text-xs font-extrabold text-white shadow-sm transition hover:bg-red-600 active:scale-[0.98] disabled:opacity-60 sm:px-3"
                aria-label="ロケ地に決定する"
                title="この街区をロケ決定済みにする"
              >
                <Flag className="h-3.5 w-3.5" />
                <span>ロケ決定</span>
              </button>
            )}

            {/* Issue #6: ロケ決定取消ボタン（selected 時のみ） */}
            {district.status === 'selected' && (
              <button
                type="button"
                onClick={handleCancelSelected}
                disabled={statusUpdating}
                className="inline-flex h-9 items-center gap-1 rounded-xl border border-red-200 bg-red-50 px-2.5 text-xs font-bold text-red-700 shadow-sm transition hover:bg-red-100 active:scale-[0.98] disabled:opacity-60 sm:px-3"
                aria-label="ロケ決定を取り消す"
                title="決定済みを取り消して未ロケに戻す"
              >
                <Undo2 className="h-3.5 w-3.5" />
                <span>決定取消</span>
              </button>
            )}

            {/* ロケ完了 / ロケ再開ボタン */}
            <button
              type="button"
              onClick={handleToggleComplete}
              disabled={statusUpdating}
              className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-extrabold text-white shadow-sm transition active:scale-[0.98] disabled:opacity-60 sm:px-3.5 sm:text-sm ${
                isCompleted
                  ? 'bg-amber-500 hover:bg-amber-600'
                  : 'bg-emerald-600 hover:bg-emerald-700'
              }`}
            >
              {isCompleted ? (
                <>
                  <PlayCircle className="h-4 w-4" />
                  ロケ再開
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-4 w-4" />
                  ロケ完了
                </>
              )}
            </button>
          </div>
        </div>

        {/* Issue #22: ピン色選択・ラベル設定バー */}
        {!movingState && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-white px-3 py-1.5 sm:px-4">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-slate-600">
                <Palette className="h-3.5 w-3.5 text-slate-500" />
                ピン色:
              </span>
              <button
                type="button"
                onClick={() => setSelectedColorId(null)}
                aria-pressed={selectedColorId === null}
                title="標準 (#ea580c)"
                className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2 text-[11px] font-bold transition ${
                  selectedColorId === null
                    ? 'border-slate-900 bg-slate-900 text-white shadow-sm ring-2 ring-slate-900/15'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span
                  className="h-3.5 w-3.5 shrink-0 rounded-full border border-white/90 shadow-sm"
                  style={{ backgroundColor: '#ea580c' }}
                />
                <span>標準</span>
              </button>
              {district.spotColors.map((sc) => {
                const active = selectedColorId === sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => setSelectedColorId(sc.id)}
                    aria-pressed={active}
                    title={sc.label ? `${sc.label} (${sc.color})` : sc.color}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2 text-[11px] font-bold transition ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white shadow-sm ring-2 ring-slate-900/15'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span
                      className="h-3.5 w-3.5 shrink-0 rounded-full border border-white/90 shadow-sm"
                      style={{ backgroundColor: sc.color }}
                    />
                    {sc.label && <span className="max-w-[7rem] truncate">{sc.label}</span>}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => setColorDialogOpen(true)}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[11px] font-bold text-slate-700 transition hover:bg-slate-100"
              aria-label="ピンの色・ラベルを設定"
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>色・ラベル設定</span>
            </button>
          </div>
        )}

        {/* Issue #1: 住所検索バー */}
        {!isCompleted && !movingState && (
          <form
            onSubmit={handleGeocodeSubmit}
            className="flex items-center gap-2 border-t border-slate-100 bg-slate-50/80 px-3 py-2 sm:px-4"
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchAddress}
                disabled={geocoding}
                onChange={(e) => setSearchAddress(e.target.value)}
                placeholder={`住所で検索してピンを立てる（例: ${district.municipality}${district.name}1-1）`}
                aria-label="お店の住所を検索"
                className="h-9 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-8 text-sm text-slate-900 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 disabled:opacity-60"
              />
              {searchAddress && (
                <button
                  type="button"
                  onClick={() => setSearchAddress('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                  aria-label="検索語をクリア"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={geocoding || !searchAddress.trim()}
              className="inline-flex h-9 shrink-0 items-center justify-center gap-1 rounded-xl bg-orange-500 px-3 text-xs font-extrabold text-white shadow-sm transition hover:bg-orange-600 active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-slate-300 sm:px-4"
            >
              {geocoding ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <MapPin className="h-3.5 w-3.5" />
              )}
              <span>検索</span>
            </button>
          </form>
        )}

        {/* ロケ完了ロック通知バナー */}
        {isCompleted && (
          <div className="flex items-center justify-center gap-1.5 border-t border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800">
            <Lock className="h-3.5 w-3.5 shrink-0" />
            ロケ完了済みのため新規登録はできません（「ロケ再開」で編集可能）
          </div>
        )}
      </header>

      {/* 地図エリア */}
      <main className="relative flex-1 overflow-hidden">
        <div ref={mapContainerRef} className="h-full w-full" />

        {/* Issue #2: 位置微調整モードのフローティングバー */}
        {movingState && (
          <div className="absolute inset-x-3 top-3 z-20 mx-auto max-w-lg rounded-2xl border border-blue-200 bg-white/95 p-3 shadow-xl backdrop-blur">
            <div className="flex items-start gap-2">
              <Move className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-extrabold text-slate-900 sm:text-sm">
                  「{movingState.spot.name}」の位置を微調整中
                </p>
                <p className="text-[11px] font-medium text-slate-600">
                  青いピンをドラッグ、または地図をタップして移動してください
                </p>
                <p className="mt-0.5 text-[10px] font-mono text-slate-400">
                  {movingState.lat.toFixed(6)}, {movingState.lng.toFixed(6)}
                </p>
              </div>
            </div>
            <div className="mt-2.5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleCancelMove}
                disabled={movingState.saving}
                className="h-9 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleConfirmMove}
                disabled={movingState.saving}
                className="inline-flex h-9 items-center gap-1 rounded-xl bg-blue-600 px-4 text-xs font-extrabold text-white shadow-sm hover:bg-blue-700 disabled:opacity-60"
              >
                {movingState.saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" />
                )}
                この位置で確定
              </button>
            </div>
          </div>
        )}

        {/* 街区ポリゴン非同期取得中の進捗チップ（市区町村単位プロジェクト初回表示時） */}
        {district.subpolygonsLoading && (
          <div className="pointer-events-none absolute left-1/2 top-3 z-20 inline-flex -translate-x-1/2 items-center gap-2 rounded-xl border border-blue-200 bg-white/95 px-3 py-1.5 text-xs font-bold text-blue-800 shadow-md backdrop-blur">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
            <span>
              丁目・街区ポリゴンを取得中...
              {district.subpolygonsTotal > 0
                ? ` (${district.subpolygonsDone} / ${district.subpolygonsTotal} 町名)`
                : ''}
            </span>
          </div>
        )}

        {/* 左上: 背景地図切替セレクトボックス（移動モード中は非表示で視認性確保） */}
        {!movingState && (
          <div className="absolute left-3 top-3 z-10 flex items-center gap-2">
            <select
              value={baseMap}
              onChange={(e) => setBaseMap(e.target.value as BaseMapId)}
              aria-label="背景地図を選択"
              className="h-10 rounded-xl border border-slate-200 bg-white/95 px-3 text-xs font-bold text-slate-800 shadow-md backdrop-blur outline-none focus:border-orange-500 sm:text-sm"
            >
              {BASE_MAPS.map((bm) => (
                <option key={bm.id} value={bm.id}>
                  {bm.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Issue #19: 登録済み訪問地のフローティング一覧テーブル */}
        {!movingState && (
          <SpotListFloatTable
            spots={district.spots}
            spotColors={district.spotColors}
            selectedSpotId={selectedSpotId}
            onSelectSpot={handleFocusSpot}
          />
        )}

        {/* 右上: 現在位置 & 街区に戻るボタン */}
        {!movingState && (
          <div className="absolute right-3 top-3 z-10 flex flex-col gap-2">
            <button
              type="button"
              onClick={handleLocateMe}
              disabled={locating}
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white/95 text-blue-600 shadow-md backdrop-blur transition hover:bg-blue-50 active:scale-95 disabled:opacity-60"
              aria-label="現在位置を表示"
              title="現在位置へ移動"
            >
              {locating ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <Crosshair className="h-5 w-5" />
              )}
            </button>
            <button
              type="button"
              onClick={handleFitDistrict}
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white/95 text-slate-700 shadow-md backdrop-blur transition hover:bg-slate-50 active:scale-95"
              aria-label="街区全体を表示"
              title="街区全体に戻る"
            >
              <Target className="h-5 w-5" />
            </button>
          </div>
        )}

        {/* 下部中央ヒント */}
        {!isCompleted && !movingState && (
          <div className="pointer-events-none absolute bottom-4 left-3 z-10 inline-flex items-center gap-1.5 rounded-xl bg-white/90 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-md backdrop-blur">
            <MapPin className="h-3.5 w-3.5 text-orange-500" />
            地図をタップして訪問地点を記録
          </div>
        )}
      </main>

      {/* 訪問地点ダイアログ */}
      <SpotDialog
        open={dialogState.open}
        mode={dialogState.mode}
        readOnly={isCompleted}
        projectId={district.projectId}
        lat={dialogState.lat}
        lng={dialogState.lng}
        initialAddress={dialogState.initialAddress}
        initialColorId={dialogState.initialColorId}
        spotColors={district.spotColors}
        spot={dialogState.spot}
        onClose={handleCloseDialog}
        onSave={handleSaveSpot}
        onDelete={handleDeleteSpot}
        onStartMove={handleStartMove}
      />

      {/* Issue #22: ピン色・ラベル設定ダイアログ */}
      <SpotColorsDialog
        open={colorDialogOpen}
        spotColors={district.spotColors}
        spotCountByColorId={spotCountByColorId}
        onClose={() => setColorDialogOpen(false)}
        onSave={handleSaveSpotColors}
      />
    </div>
  );
}
