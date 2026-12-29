import { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import type { DistrictStatus, DistrictSummary } from '../../shared/types';
import {
  computeDistrictPixelSize,
  computeOverallBBox,
  createSvgProjection,
  geometryToSvgPath,
} from '../utils/geo';

interface Props {
  districts: DistrictSummary[];
  onDistrictClick: (district: DistrictSummary) => void;
  highlightedDistrictId?: number | null;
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

interface ViewTransform {
  x: number;
  y: number;
  scale: number;
}

const INITIAL_TRANSFORM: ViewTransform = { x: 0, y: 0, scale: 1 };
const MIN_SCALE = 0.7;
const MAX_SCALE = 14;
const CLICK_THRESHOLD_PX = 6;

export function DistrictSvgMap({ districts, onDistrictClick, highlightedDistrictId }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [transform, setTransform] = useState<ViewTransform>(INITIAL_TRANSFORM);
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragStartRef = useRef<{
    x: number;
    y: number;
    startTx: number;
    startTy: number;
    moved: boolean;
  } | null>(null);
  const pinchStartRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    transform: ViewTransform;
  } | null>(null);
  const suppressClickRef = useRef(false);

  const mapData = useMemo(() => {
    const bbox = computeOverallBBox(districts);
    if (!bbox) return null;
    const projection = createSvgProjection(bbox, 1000, 1000, 48);

    const items = districts.map((district) => {
      const pathD = geometryToSvgPath(district.geojson, projection);
      const [cx, cy] = projection.project(district.centerLng, district.centerLat);
      const pixelSize = computeDistrictPixelSize(district.bbox, projection);
      const pins = district.spots.map((spot) => {
        const [px, py] = projection.project(spot.lng, spot.lat);
        return { ...spot, x: px, y: py };
      });
      return { district, pathD, cx, cy, pixelSize, pins };
    });

    // 赤・緑・ハイライトが境界線で目立ちやすいように描画順を整理
    items.sort((a, b) => {
      const order = (d: DistrictSummary) => {
        if (d.id === highlightedDistrictId) return 3;
        if (d.status === 'selected') return 2;
        if (d.status === 'completed') return 1;
        return 0;
      };
      return order(a.district) - order(b.district);
    });

    return { projection, items };
  }, [districts, highlightedDistrictId]);

  // 街区数が変わったらズームリセット
  useEffect(() => {
    setTransform(INITIAL_TRANSFORM);
  }, [districts.length]);

  const zoomAt = (factor: number, clientX?: number, clientY?: number) => {
    const el = containerRef.current;
    if (!el || !mapData) return;
    const rect = el.getBoundingClientRect();

    const px = clientX !== undefined ? clientX - rect.left : rect.width / 2;
    const py = clientY !== undefined ? clientY - rect.top : rect.height / 2;

    setTransform((prev) => {
      const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, prev.scale * factor));
      const ratio = nextScale / prev.scale;
      return {
        scale: nextScale,
        x: px - (px - prev.x) * ratio,
        y: py - (py - prev.y) * ratio,
      };
    });
  };

  // passive: false でホイールズームをスムーズに制御
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      zoomAt(factor, e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    // ズームボタン等のクリックはドラッグ扱いしない
    if ((e.target as HTMLElement).closest('button')) return;

    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 1) {
      dragStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        startTx: transform.x,
        startTy: transform.y,
        moved: false,
      };
      pinchStartRef.current = null;
      suppressClickRef.current = false;
    } else if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const rect = containerRef.current?.getBoundingClientRect();
      pinchStartRef.current = {
        dist: Math.max(dist, 1),
        midX: (pts[0].x + pts[1].x) / 2 - (rect?.left ?? 0),
        midY: (pts[0].y + pts[1].y) / 2 - (rect?.top ?? 0),
        transform,
      };
      suppressClickRef.current = true;
      setIsDragging(true);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2 && pinchStartRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const rect = containerRef.current?.getBoundingClientRect();
      const midX = (pts[0].x + pts[1].x) / 2 - (rect?.left ?? 0);
      const midY = (pts[0].y + pts[1].y) / 2 - (rect?.top ?? 0);
      const start = pinchStartRef.current;

      const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, start.transform.scale * (dist / start.dist)));
      const ratio = nextScale / start.transform.scale;
      setTransform({
        scale: nextScale,
        x: midX - (start.midX - start.transform.x) * ratio,
        y: midY - (start.midY - start.transform.y) * ratio,
      });
      return;
    }

    if (pointersRef.current.size === 1 && dragStartRef.current) {
      const dx = e.clientX - dragStartRef.current.x;
      const dy = e.clientY - dragStartRef.current.y;
      if (!dragStartRef.current.moved && Math.hypot(dx, dy) > CLICK_THRESHOLD_PX) {
        dragStartRef.current.moved = true;
        suppressClickRef.current = true;
        setIsDragging(true);
      }
      if (dragStartRef.current.moved) {
        setTransform((prev) => ({
          ...prev,
          x: dragStartRef.current!.startTx + dx,
          y: dragStartRef.current!.startTy + dy,
        }));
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

  if (!mapData) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-50 text-sm text-slate-500">
        表示できる街区ポリゴンがありません。
      </div>
    );
  }

  const { projection, items } = mapData;
  const invScale = 1 / transform.scale;
  const pinScale = Math.min(1.15, Math.max(0.32, Math.pow(invScale, 0.82)));
  const hoveredItem = hoveredId !== null ? items.find((i) => i.district.id === hoveredId) : null;

  return (
    <div
      ref={containerRef}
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
      <div
        className="h-full w-full origin-top-left will-change-transform"
        style={{
          transform: `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`,
        }}
      >
        <svg
          viewBox={`0 0 ${projection.width} ${projection.height}`}
          className="h-full w-full"
          preserveAspectRatio="xMidYMid meet"
        >
          {/* 街区ポリゴン層 */}
          <g>
            {items.map(({ district, pathD }) => {
              const style = STATUS_STYLE[district.status];
              const isHovered = hoveredId === district.id;
              const isHighlighted = highlightedDistrictId === district.id;
              return (
                <path
                  key={district.id}
                  d={pathD}
                  fill={isHovered ? style.hoverFill : style.fill}
                  stroke={isHighlighted ? '#f59e0b' : style.stroke}
                  strokeWidth={isHighlighted ? 3.5 * invScale : Math.max(0.9, 1.4 * invScale)}
                  strokeLinejoin="round"
                  fillRule="evenodd"
                  className="cursor-pointer transition-colors duration-150"
                  onMouseEnter={() => setHoveredId(district.id)}
                  onMouseLeave={() => setHoveredId((prev) => (prev === district.id ? null : prev))}
                  onClick={() => handleDistrictSelect(district)}
                >
                  <title>{district.name}</title>
                </path>
              );
            })}
          </g>

          {/* 街区名ラベル層 */}
          <g className="pointer-events-none">
            {items.map(({ district, cx, cy, pixelSize }) => {
              const effectiveSize = pixelSize * transform.scale;
              // 画面上で極端に小さいポリゴンでも、選択中・完了・ホバー時はラベルを表示
              const showLabel =
                effectiveSize >= 34 ||
                district.status !== 'unvisited' ||
                hoveredId === district.id ||
                highlightedDistrictId === district.id;
              if (!showLabel) return null;

              const baseFontSize = Math.min(13, Math.max(6.5, effectiveSize * 0.14));
              const fontSize = baseFontSize * invScale;
              const labelText =
                district.name.length > 10 && effectiveSize < 90
                  ? district.name.slice(0, 9) + '…'
                  : district.name;

              return (
                <text
                  key={`label-${district.id}`}
                  x={cx}
                  y={cy}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize={fontSize}
                  fontWeight={district.status === 'unvisited' ? 600 : 700}
                  fill={district.status === 'unvisited' ? '#1e293b' : '#ffffff'}
                  stroke={district.status === 'unvisited' ? '#ffffff' : '#0f172a'}
                  strokeWidth={fontSize * 0.32}
                  strokeLinejoin="round"
                  style={{ paintOrder: 'stroke fill' }}
                >
                  {labelText}
                </text>
              );
            })}
          </g>

          {/* 訪問地点ピン層 */}
          <g className="pointer-events-none">
            {items.map(({ district, pins }) =>
              pins.map((pin) => (
                <g
                  key={`pin-${pin.id}`}
                  transform={`translate(${pin.x}, ${pin.y}) scale(${pinScale})`}
                >
                  <title>{`${district.name}: ${pin.name}`}</title>
                  {/* ピンの影 */}
                  <ellipse cx="0" cy="0" rx="5" ry="2.2" fill="rgba(15,23,42,0.28)" />
                  {/* マップピン本体 */}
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
      </div>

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

      {/* ズームコントロール */}
      <div className="absolute bottom-4 right-3 flex flex-col gap-1.5 sm:right-4">
        <button
          type="button"
          onClick={() => zoomAt(1.35)}
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white/95 text-slate-700 shadow-md backdrop-blur transition hover:bg-slate-50 active:scale-95"
          aria-label="拡大"
        >
          <Plus className="h-5 w-5" />
        </button>
        <button
          type="button"
          onClick={() => zoomAt(1 / 1.35)}
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white/95 text-slate-700 shadow-md backdrop-blur transition hover:bg-slate-50 active:scale-95"
          aria-label="縮小"
        >
          <Minus className="h-5 w-5" />
        </button>
        <button
          type="button"
          onClick={() => setTransform(INITIAL_TRANSFORM)}
          className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white/95 text-slate-700 shadow-md backdrop-blur transition hover:bg-slate-50 active:scale-95"
          aria-label="表示をリセット"
          title="全体表示に戻す"
        >
          <RotateCcw className="h-4 w-4" />
        </button>
      </div>

      {/* 操作ヒント */}
      <div className="pointer-events-none absolute bottom-4 left-3 rounded-lg bg-white/85 px-2.5 py-1 text-[11px] font-medium text-slate-600 shadow-sm backdrop-blur sm:left-4">
        街区をタップして街歩き地図へ
      </div>
    </div>
  );
}
