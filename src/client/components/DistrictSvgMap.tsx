import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import type { DistrictStatus, DistrictSummary } from '../../shared/types';
import {
  computeOverallBBox,
  createSvgProjection,
  geometryToSvgPath,
} from '../utils/geo';

interface Props {
  districts: DistrictSummary[];
  onDistrictClick: (district: DistrictSummary) => void;
  highlightedDistrictId?: number | null;
  focusDistrictId?: number | null;
  focusRequestSeq?: number;
}

const STATUS_STYLE: Record<
  DistrictStatus,
  { fill: string; hoverFill: string; stroke: string }
> = {
  unvisited: {
    fill: '#cbd5e1',
    hoverFill: '#94a3b8',
    stroke: '#ffffff',
  },
  selected: {
    fill: '#ef4444',
    hoverFill: '#dc2626',
    stroke: '#ffffff',
  },
  completed: {
    fill: '#22c55e',
    hoverFill: '#16a34a',
    stroke: '#ffffff',
  },
};

interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface LabelRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const MIN_ZOOM = 0.8;
const MAX_ZOOM = 80;
const CLICK_THRESHOLD_PX = 6;

function rectsOverlap(a: LabelRect, b: LabelRect): boolean {
  return !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
}

/**
 * コンテナ実サイズ (cw x ch) にアスペクト比を合わせた初期 viewBox を算出
 */
function fitBoxToViewport(
  target: { x: number; y: number; w: number; h: number },
  cw: number,
  ch: number
): ViewBox {
  const safeCw = Math.max(cw, 1);
  const safeCh = Math.max(ch, 1);
  const viewAspect = safeCw / safeCh;
  const targetAspect = Math.max(target.w, 1e-6) / Math.max(target.h, 1e-6);

  if (targetAspect > viewAspect) {
    const w = target.w;
    const h = w / viewAspect;
    return { x: target.x, y: target.y - (h - target.h) / 2, w, h };
  } else {
    const h = target.h;
    const w = h * viewAspect;
    return { x: target.x - (w - target.w) / 2, y: target.y, w, h };
  }
}

export function DistrictSvgMap({
  districts,
  onDistrictClick,
  highlightedDistrictId,
  focusDistrictId,
  focusRequestSeq,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<{ w: number; h: number }>({ w: 800, h: 600 });
  const [viewBox, setViewBox] = useState<ViewBox>({ x: 0, y: 0, w: 1000, h: 1000 });
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [labelMode, setLabelMode] = useState<'auto' | 'all'>('auto');

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragStartRef = useRef<{
    clientX: number;
    clientY: number;
    startVb: ViewBox;
    moved: boolean;
  } | null>(null);
  const pinchStartRef = useRef<{
    dist: number;
    midClientX: number;
    midClientY: number;
    startVb: ViewBox;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const lastFittedKeyRef = useRef<string>('');

  // コンテナの実サイズを監視（ResizeObserver）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewport({ w: rect.width, h: rect.height });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const mapData = useMemo(() => {
    const bbox = computeOverallBBox(districts);
    if (!bbox) return null;
    const projection = createSvgProjection(bbox, 1000, 1000, 48);

    const items = districts.map((district) => {
      const pathD = geometryToSvgPath(district.geojson, projection);
      const [cx, cy] = projection.project(district.centerLng, district.centerLat);
      const [bx1, by1] = projection.project(district.bbox[0], district.bbox[3]);
      const [bx2, by2] = projection.project(district.bbox[2], district.bbox[1]);
      const minX = Math.min(bx1, bx2);
      const maxX = Math.max(bx1, bx2);
      const minY = Math.min(by1, by2);
      const maxY = Math.max(by1, by2);
      const worldArea = Math.max(0, (maxX - minX) * (maxY - minY));
      const pins = district.spots.map((spot) => {
        const [px, py] = projection.project(spot.lng, spot.lat);
        return { ...spot, x: px, y: py };
      });
      return {
        district,
        pathD,
        cx,
        cy,
        minX,
        maxX,
        minY,
        maxY,
        worldArea,
        pins,
      };
    });

    items.sort((a, b) => {
      const order = (d: DistrictSummary) => {
        if (d.id === highlightedDistrictId) return 3;
        if (d.status === 'selected') return 2;
        if (d.status === 'completed') return 1;
        return 0;
      };
      return order(a.district) - order(b.district);
    });

    const initialTarget = { x: 0, y: 0, w: projection.width, h: projection.height };
    return { projection, items, initialTarget };
  }, [districts, highlightedDistrictId]);

  const initialViewBox = useMemo(() => {
    if (!mapData) return { x: 0, y: 0, w: 1000, h: 1000 };
    return fitBoxToViewport(mapData.initialTarget, viewport.w, viewport.h);
  }, [mapData, viewport.w, viewport.h]);

  // 街区データが変わった初回に初期 viewBox をセット
  useEffect(() => {
    if (!mapData) return;
    const key = `${districts.length}:${districts[0]?.projectId ?? 0}`;
    if (lastFittedKeyRef.current !== key) {
      lastFittedKeyRef.current = key;
      setViewBox(fitBoxToViewport(mapData.initialTarget, viewport.w, viewport.h));
    }
  }, [mapData, districts, viewport.w, viewport.h]);

  // 1 SVG 単位あたり何 CSS px か（高解像度逆スケール係数）
  const pxPerUnit = viewport.w / Math.max(viewBox.w, 1e-6);
  const basePxPerUnit = viewport.w / Math.max(initialViewBox.w, 1e-6);
  const currentZoom = Math.max(0.1, pxPerUnit / Math.max(basePxPerUnit, 1e-6));

  // 指定した街区の bbox へフォーカス（街区一覧ドロワーから呼び出し）
  useEffect(() => {
    if (!mapData || !focusDistrictId) return;
    const found = mapData.items.find((i) => i.district.id === focusDistrictId);
    if (!found) return;
    const spanW = Math.max(found.maxX - found.minX, 6);
    const spanH = Math.max(found.maxY - found.minY, 6);
    const padX = Math.max(spanW * 0.9, 10);
    const padY = Math.max(spanH * 0.9, 10);
    const nextBox = fitBoxToViewport(
      {
        x: found.minX - padX,
        y: found.minY - padY,
        w: spanW + padX * 2,
        h: spanH + padY * 2,
      },
      viewport.w,
      viewport.h
    );
    setViewBox(nextBox);
    setHoveredId(focusDistrictId);
  }, [focusDistrictId, focusRequestSeq, mapData, viewport.w, viewport.h]);

  const zoomAt = useCallback(
    (factor: number, clientX?: number, clientY?: number) => {
      const el = containerRef.current;
      if (!el || !mapData) return;
      const rect = el.getBoundingClientRect();
      const relX =
        clientX !== undefined ? (clientX - rect.left) / Math.max(rect.width, 1) : 0.5;
      const relY =
        clientY !== undefined ? (clientY - rect.top) / Math.max(rect.height, 1) : 0.5;

      const baseVb = fitBoxToViewport(mapData.initialTarget, rect.width, rect.height);
      const minW = baseVb.w / MAX_ZOOM;
      const maxW = baseVb.w / MIN_ZOOM;

      setViewBox((prev) => {
        const anchorX = prev.x + prev.w * relX;
        const anchorY = prev.y + prev.h * relY;
        const nextW = Math.min(maxW, Math.max(minW, prev.w / factor));
        const nextH = nextW * (prev.h / Math.max(prev.w, 1e-6));
        return {
          x: anchorX - nextW * relX,
          y: anchorY - nextH * relY,
          w: nextW,
          h: nextH,
        };
      });
    },
    [mapData]
  );

  // passive: false でホイールズームを制御
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.25 : 1 / 1.25;
      zoomAt(factor, e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    zoomAt(2.2, e.clientX, e.clientY);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if ((e.target as HTMLElement).closest('button')) return;

    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 1) {
      dragStartRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        startVb: viewBox,
        moved: false,
      };
      pinchStartRef.current = null;
      suppressClickRef.current = false;
    } else if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchStartRef.current = {
        dist: Math.max(dist, 1),
        midClientX: (pts[0].x + pts[1].x) / 2,
        midClientY: (pts[0].y + pts[1].y) / 2,
        startVb: viewBox,
      };
      suppressClickRef.current = true;
      setIsDragging(true);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const el = containerRef.current;
    if (!el || !mapData) return;
    const rect = el.getBoundingClientRect();

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midClientX = (pts[0].x + pts[1].x) / 2;
      const midClientY = (pts[0].y + pts[1].y) / 2;
      const start = pinchStartRef.current;

      const baseVb = fitBoxToViewport(mapData.initialTarget, rect.width, rect.height);
      const minW = baseVb.w / MAX_ZOOM;
      const maxW = baseVb.w / MIN_ZOOM;

      const relStartX = (start.midClientX - rect.left) / Math.max(rect.width, 1);
      const relStartY = (start.midClientY - rect.top) / Math.max(rect.height, 1);
      const anchorWorldX = start.startVb.x + start.startVb.w * relStartX;
      const anchorWorldY = start.startVb.y + start.startVb.h * relStartY;

      const scaleFactor = dist / start.dist;
      const nextW = Math.min(maxW, Math.max(minW, start.startVb.w / scaleFactor));
      const nextH = nextW * (rect.height / Math.max(rect.width, 1));

      const relNowX = (midClientX - rect.left) / Math.max(rect.width, 1);
      const relNowY = (midClientY - rect.top) / Math.max(rect.height, 1);

      setViewBox({
        x: anchorWorldX - nextW * relNowX,
        y: anchorWorldY - nextH * relNowY,
        w: nextW,
        h: nextH,
      });
      return;
    }

    if (pointersRef.current.size === 1 && dragStartRef.current) {
      const dxPx = e.clientX - dragStartRef.current.clientX;
      const dyPx = e.clientY - dragStartRef.current.clientY;
      if (!dragStartRef.current.moved && Math.hypot(dxPx, dyPx) > CLICK_THRESHOLD_PX) {
        dragStartRef.current.moved = true;
        suppressClickRef.current = true;
        setIsDragging(true);
      }
      if (dragStartRef.current.moved) {
        const startVb = dragStartRef.current.startVb;
        const dxWorld = (dxPx / Math.max(rect.width, 1)) * startVb.w;
        const dyWorld = (dyPx / Math.max(rect.height, 1)) * startVb.h;
        setViewBox({
          x: startVb.x - dxWorld,
          y: startVb.y - dyWorld,
          w: startVb.w,
          h: startVb.h,
        });
      }
    }
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }
    if (pointersRef.current.size === 0) {
      dragStartRef.current = null;
      setIsDragging(false);
    }
  };

  const handleDistrictSelect = (district: DistrictSummary) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    onDistrictClick(district);
  };

  const handleResetView = () => {
    if (!mapData) return;
    setViewBox(fitBoxToViewport(mapData.initialTarget, viewport.w, viewport.h));
  };

  // 画面内カリング＋優先度付き衝突回避ラベル計算（スクリーン px 基準で常にクッキリ）
  const visibleLabels = useMemo(() => {
    if (!mapData) return [];
    const vb = viewBox;
    const ppu = viewport.w / Math.max(vb.w, 1e-6);

    const candidates = mapData.items
      .filter((item) => {
        // viewBox 外（マージン付き）はスキップ
        const padX = vb.w * 0.08;
        const padY = vb.h * 0.08;
        if (
          item.maxX < vb.x - padX ||
          item.minX > vb.x + vb.w + padX ||
          item.maxY < vb.y - padY ||
          item.minY > vb.y + vb.h + padY
        ) {
          return false;
        }
        const screenW = (item.maxX - item.minX) * ppu;
        const screenH = (item.maxY - item.minY) * ppu;
        const screenMax = Math.max(screenW, screenH);
        if (labelMode === 'all') return true;
        return (
          screenMax >= 15 ||
          item.district.status !== 'unvisited' ||
          item.district.id === hoveredId ||
          item.district.id === highlightedDistrictId
        );
      })
      .sort((a, b) => {
        const priority = (item: typeof a) => {
          if (item.district.id === hoveredId) return 4;
          if (item.district.id === highlightedDistrictId) return 3;
          if (item.district.status === 'selected') return 2;
          if (item.district.status === 'completed') return 1;
          return 0;
        };
        const pDiff = priority(b) - priority(a);
        if (pDiff !== 0) return pDiff;
        return b.worldArea - a.worldArea;
      });

    const placed: LabelRect[] = [];
    const result: Array<{
      id: number;
      name: string;
      cx: number;
      cy: number;
      fontSizeUnit: number;
      strokeUnit: number;
      status: DistrictStatus;
      isHovered: boolean;
    }> = [];

    for (const item of candidates) {
      const sx = (item.cx - vb.x) * ppu;
      const sy = (item.cy - vb.y) * ppu;
      if (sx < -40 || sx > viewport.w + 40 || sy < -20 || sy > viewport.h + 20) continue;

      const screenMax = Math.max((item.maxX - item.minX) * ppu, (item.maxY - item.minY) * ppu);
      const isSpecial =
        item.district.id === hoveredId ||
        item.district.id === highlightedDistrictId ||
        item.district.status !== 'unvisited';

      // スクリーン上で見やすいサイズ（通常 10.5〜13.5px、強調 11.5〜14.5px）
      const fontSizePx = isSpecial
        ? Math.min(14.5, Math.max(11.5, screenMax * 0.17))
        : Math.min(13.5, Math.max(10.5, screenMax * 0.16));

      const labelText =
        labelMode === 'auto' && item.district.name.length > 12 && screenMax < 110
          ? item.district.name.slice(0, 11) + '…'
          : item.district.name;

      // 日本語文字幅を実描画に近づけて過剰な間引きを防止
      let estWidthPx = 0;
      for (const ch of labelText) {
        estWidthPx += ch.charCodeAt(0) > 127 ? fontSizePx * 0.92 : fontSizePx * 0.56;
      }
      const halfW = estWidthPx / 2 + 1;
      const halfH = fontSizePx * 0.48;
      const rect: LabelRect = {
        x1: sx - halfW,
        y1: sy - halfH,
        x2: sx + halfW,
        y2: sy + halfH,
      };

      // 「自動」モードでは衝突時にスキップ（「全て」モード・ホバー・ハイライトは常に表示）
      if (
        labelMode === 'auto' &&
        item.district.id !== hoveredId &&
        item.district.id !== highlightedDistrictId &&
        placed.some((p) => rectsOverlap(p, rect))
      ) {
        continue;
      }

      placed.push(rect);
      result.push({
        id: item.district.id,
        name: labelText,
        cx: item.cx,
        cy: item.cy,
        fontSizeUnit: fontSizePx / ppu,
        strokeUnit: (fontSizePx * 0.3) / ppu,
        status: item.district.status,
        isHovered: item.district.id === hoveredId,
      });
    }

    return result;
  }, [mapData, viewBox, viewport.w, viewport.h, hoveredId, highlightedDistrictId, labelMode]);

  if (!mapData) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-50 text-sm text-slate-500">
        表示できる街区ポリゴンがありません。
      </div>
    );
  }

  const { items } = mapData;
  const invUnit = 1 / Math.max(pxPerUnit, 1e-6); // スクリーン 1px 相当の SVG 単位
  const pinUnitScale = invUnit * 1.0; // ズームに関わらず一定の見やすいピンサイズ
  const hoveredItem = hoveredId !== null ? items.find((i) => i.district.id === hoveredId) : null;

  return (
    <div
      ref={containerRef}
      onDoubleClick={handleDoubleClick}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUpOrCancel}
      onPointerCancel={handlePointerUpOrCancel}
      onPointerLeave={handlePointerUpOrCancel}
      className={`relative h-full w-full overflow-hidden bg-[#f8fafc] touch-none select-none ${
        isDragging ? 'cursor-grabbing' : 'cursor-grab'
      }`}
      style={{
        backgroundImage:
          'radial-gradient(rgba(148, 163, 184, 0.25) 1px, transparent 1px)',
        backgroundSize: '20px 20px',
      }}
    >
      {/* CSS transform: scale() を使わず viewBox 自体を更新することで常に高解像度ベクター描画 */}
      <svg
        viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
        className="block h-full w-full"
        shapeRendering="geometricPrecision"
      >
        {/* 街区ポリゴン層 */}
        <g>
          {items.map(({ district, pathD }) => {
            const style = STATUS_STYLE[district.status];
            const isHovered = hoveredId === district.id;
            const isHighlighted = highlightedDistrictId === district.id;
            const strokePx = isHighlighted ? 3 : isHovered ? 2.2 : 1;
            return (
              <path
                key={district.id}
                d={pathD}
                fill={isHovered ? style.hoverFill : style.fill}
                stroke={isHighlighted ? '#f59e0b' : style.stroke}
                strokeWidth={strokePx * invUnit}
                strokeLinejoin="round"
                fillRule="evenodd"
                className="cursor-pointer transition-colors duration-100"
                onMouseEnter={() => setHoveredId(district.id)}
                onMouseLeave={() => setHoveredId((prev) => (prev === district.id ? null : prev))}
                onClick={() => handleDistrictSelect(district)}
              >
                <title>{district.name}</title>
              </path>
            );
          })}
        </g>

        {/* 街区名ラベル層（画面内カリング＆衝突回避済み） */}
        <g className="pointer-events-none">
          {visibleLabels.map((label) => (
            <text
              key={`label-${label.id}`}
              x={label.cx}
              y={label.cy}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={label.fontSizeUnit}
              fontWeight={label.status === 'unvisited' && !label.isHovered ? 600 : 700}
              fill={label.status === 'unvisited' ? '#1e293b' : '#ffffff'}
              stroke={label.status === 'unvisited' ? '#ffffff' : '#0f172a'}
              strokeWidth={label.strokeUnit}
              strokeLinejoin="round"
              style={{ paintOrder: 'stroke fill' }}
            >
              {label.name}
            </text>
          ))}
        </g>

        {/* 訪問地点ピン層 */}
        <g className="pointer-events-none">
          {items.map(({ district, pins }) =>
            pins.map((pin) => (
              <g
                key={`pin-${pin.id}`}
                transform={`translate(${pin.x}, ${pin.y}) scale(${pinUnitScale})`}
              >
                <title>{`${district.name}: ${pin.name}`}</title>
                <ellipse cx="0" cy="0" rx="5" ry="2.2" fill="rgba(15,23,42,0.28)" />
                <path
                  d="M0,0 C-5,-7 -10,-12 -10,-18 A10,10 0 1,1 10,-18 C10,-12 5,-7 0,0 Z"
                  fill="#f97316"
                  stroke="#ffffff"
                  strokeWidth="2.2"
                />
                <circle cx="0" cy="-18" r="3.6" fill="#ffffff" />
              </g>
            ))
          )}
        </g>
      </svg>

      {/* ホバー中の街区情報チップ（PC向け） */}
      {hoveredItem && (
        <div className="pointer-events-none absolute left-3 top-3 hidden rounded-lg border border-slate-200 bg-white/95 px-3 py-1.5 text-xs shadow-sm backdrop-blur sm:block">
          <div className="flex items-center gap-2">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: STATUS_STYLE[hoveredItem.district.status].fill }}
            />
            <span className="font-bold text-slate-900">{hoveredItem.district.name}</span>
            {hoveredItem.district.spotCount > 0 && (
              <span className="rounded-full bg-orange-100 px-1.5 py-0.5 text-[11px] font-semibold text-orange-700">
                ピン {hoveredItem.district.spotCount}
              </span>
            )}
          </div>
        </div>
      )}

      {/* ズームコントロール + 現在倍率表示 */}
      <div className="absolute bottom-4 right-3 flex flex-col items-center gap-1.5 sm:right-4">
        <span className="rounded-lg border border-slate-200 bg-white/95 px-2 py-0.5 text-[10px] font-mono font-bold text-slate-600 shadow-sm backdrop-blur">
          {currentZoom >= 10 ? `${currentZoom.toFixed(0)}x` : `${currentZoom.toFixed(1)}x`}
        </span>
        <button
          type="button"
          onClick={() => zoomAt(1.6)}
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white/95 text-slate-700 shadow-md backdrop-blur transition hover:bg-slate-50 active:scale-95"
          aria-label="拡大"
        >
          <Plus className="h-5 w-5" />
        </button>
        <button
          type="button"
          onClick={() => zoomAt(1 / 1.6)}
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white/95 text-slate-700 shadow-md backdrop-blur transition hover:bg-slate-50 active:scale-95"
          aria-label="縮小"
        >
          <Minus className="h-5 w-5" />
        </button>
        <button
          type="button"
          onClick={handleResetView}
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white/95 text-slate-700 shadow-md backdrop-blur transition hover:bg-slate-50 active:scale-95"
          aria-label="表示をリセット"
          title="全体表示に戻す"
        >
          <RotateCcw className="h-4 w-4" />
        </button>
      </div>

      {/* 操作ヒント + ラベル表示モード切替 */}
      <div className="absolute bottom-4 left-3 flex flex-wrap items-center gap-2 sm:left-4">
        <button
          type="button"
          onClick={() => setLabelMode((prev) => (prev === 'auto' ? 'all' : 'auto'))}
          className="rounded-lg border border-slate-200 bg-white/95 px-2.5 py-1 text-[11px] font-bold text-slate-700 shadow-sm backdrop-blur transition hover:bg-slate-50 active:scale-95"
          title="ラベルの重なり回避を切り替え"
        >
          ラベル: {labelMode === 'auto' ? '自動' : '全て'}
        </button>
        <div className="pointer-events-none hidden rounded-lg bg-white/85 px-2.5 py-1 text-[11px] font-medium text-slate-600 shadow-sm backdrop-blur sm:block">
          街区をタップして街歩き地図へ（ダブルクリックで拡大）
        </div>
      </div>
    </div>
  );
}
