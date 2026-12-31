import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MapPin, Minus, Plus, RotateCcw } from 'lucide-react';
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

interface ViewportSize {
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

/**
 * preserveAspectRatio="xMidYMid meet" と厳密に一致する SVG ワールド座標 <-> スクリーン px 変換係数
 */
function getRenderMetrics(vb: ViewBox, vp: ViewportSize) {
  const scaleX = vp.w / Math.max(vb.w, 1e-6);
  const scaleY = vp.h / Math.max(vb.h, 1e-6);
  const ppu = Math.min(scaleX, scaleY);
  const offsetX = (vp.w - vb.w * ppu) / 2;
  const offsetY = (vp.h - vb.h * ppu) / 2;
  return { ppu, offsetX, offsetY };
}

export function DistrictSvgMap({
  districts,
  onDistrictClick,
  highlightedDistrictId,
  focusDistrictId,
  focusRequestSeq,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  // 仮サイズで初期 viewBox を計算してアスペクト比ズレを起こさないよう null から開始し useLayoutEffect で同期測定
  const [viewport, setViewport] = useState<ViewportSize | null>(null);
  const [viewBox, setViewBox] = useState<ViewBox>({ x: 0, y: 0, w: 1000, h: 1000 });
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [hoveredPinId, setHoveredPinId] = useState<number | null>(null);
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
  const prevViewportRef = useRef<ViewportSize | null>(null);

  // コンテナの実サイズを初回ペイント前に同期測定し、以降リサイズも追従
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewport((prev) => {
          if (
            prev &&
            Math.abs(prev.w - rect.width) < 0.5 &&
            Math.abs(prev.h - rect.height) < 0.5
          ) {
            return prev;
          }
          return { w: rect.width, h: rect.height };
        });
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

  // 街区データ識別キー（件数・プロジェクトID・先頭街区ID）
  const mapKey = `${districts.length}:${districts[0]?.projectId ?? 0}:${districts[0]?.id ?? 0}`;

  // 初回フィット（必ず実測 viewport が確定してから）＆ リサイズ時のアスペクト比追従
  useLayoutEffect(() => {
    if (!mapData || !viewport) return;

    if (lastFittedKeyRef.current !== mapKey) {
      lastFittedKeyRef.current = mapKey;
      prevViewportRef.current = viewport;
      setViewBox(fitBoxToViewport(mapData.initialTarget, viewport.w, viewport.h));
      return;
    }

    const prevVp = prevViewportRef.current;
    if (prevVp && (Math.abs(prevVp.w - viewport.w) >= 0.5 || Math.abs(prevVp.h - viewport.h) >= 0.5)) {
      prevViewportRef.current = viewport;
      // 現在の表示中心とスケールを保ったまま新しいアスペクト比へ合わせる
      setViewBox((prev) => {
        const { ppu } = getRenderMetrics(prev, prevVp);
        const cx = prev.x + prev.w / 2;
        const cy = prev.y + prev.h / 2;
        const nextW = viewport.w / Math.max(ppu, 1e-6);
        const nextH = viewport.h / Math.max(ppu, 1e-6);
        return {
          x: cx - nextW / 2,
          y: cy - nextH / 2,
          w: nextW,
          h: nextH,
        };
      });
    }
  }, [mapData, viewport, mapKey]);

  const initialViewBox = useMemo(() => {
    if (!mapData || !viewport) return { x: 0, y: 0, w: 1000, h: 1000 };
    return fitBoxToViewport(mapData.initialTarget, viewport.w, viewport.h);
  }, [mapData, viewport]);

  const effectiveViewport = viewport ?? { w: 800, h: 600 };
  const { ppu: pxPerUnit, offsetX: renderOffsetX, offsetY: renderOffsetY } = getRenderMetrics(
    viewBox,
    effectiveViewport
  );
  const { ppu: basePxPerUnit } = getRenderMetrics(initialViewBox, effectiveViewport);
  const currentZoom = Math.max(0.1, pxPerUnit / Math.max(basePxPerUnit, 1e-6));

  // 指定した街区の bbox へフォーカス（街区一覧ドロワーから呼び出し）
  useEffect(() => {
    if (!mapData || !viewport || !focusDistrictId) return;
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
  }, [focusDistrictId, focusRequestSeq, mapData, viewport]);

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
        const nextH = nextW * (rect.height / Math.max(rect.width, 1));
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
      setHoveredPinId(null);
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
        setHoveredPinId(null);
        setIsDragging(true);
      }
      if (dragStartRef.current.moved) {
        const startVb = dragStartRef.current.startVb;
        const { ppu } = getRenderMetrics(startVb, { w: rect.width, h: rect.height });
        const dxWorld = dxPx / Math.max(ppu, 1e-6);
        const dyWorld = dyPx / Math.max(ppu, 1e-6);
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

  const handlePointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    handlePointerUpOrCancel(e);
    setHoveredPinId(null);
  };

  const handleDistrictSelect = (district: DistrictSummary) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    onDistrictClick(district);
  };

  const handleResetView = () => {
    if (!mapData || !viewport) return;
    setViewBox(fitBoxToViewport(mapData.initialTarget, viewport.w, viewport.h));
  };

  // 画面内カリング＋優先度付き衝突回避ラベル計算（実際の描画スケール ppu/offset 基準で厳密計算）
  const visibleLabels = useMemo(() => {
    if (!mapData || !viewport) return [];
    const vb = viewBox;
    const ppu = pxPerUnit;

    const candidates = mapData.items
      .filter((item) => {
        const sMinX = (item.minX - vb.x) * ppu + renderOffsetX;
        const sMaxX = (item.maxX - vb.x) * ppu + renderOffsetX;
        const sMinY = (item.minY - vb.y) * ppu + renderOffsetY;
        const sMaxY = (item.maxY - vb.y) * ppu + renderOffsetY;
        if (
          sMaxX < -40 ||
          sMinX > viewport.w + 40 ||
          sMaxY < -40 ||
          sMinY > viewport.h + 40
        ) {
          return false;
        }
        const screenMax = Math.max(sMaxX - sMinX, sMaxY - sMinY);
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
      const sx = (item.cx - vb.x) * ppu + renderOffsetX;
      const sy = (item.cy - vb.y) * ppu + renderOffsetY;
      if (sx < -40 || sx > viewport.w + 40 || sy < -20 || sy > viewport.h + 20) continue;

      const screenMax = Math.max((item.maxX - item.minX) * ppu, (item.maxY - item.minY) * ppu);
      const isSpecial =
        item.district.id === hoveredId ||
        item.district.id === highlightedDistrictId ||
        item.district.status !== 'unvisited';

      const fontSizePx = isSpecial
        ? Math.min(14.5, Math.max(11.5, screenMax * 0.17))
        : Math.min(13.5, Math.max(10.5, screenMax * 0.16));

      const labelText =
        labelMode === 'auto' && item.district.name.length > 12 && screenMax < 110
          ? item.district.name.slice(0, 11) + '…'
          : item.district.name;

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
  }, [mapData, viewBox, viewport, pxPerUnit, renderOffsetX, renderOffsetY, hoveredId, highlightedDistrictId, labelMode]);

  if (!mapData) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-50 text-sm text-slate-500">
        表示できる街区ポリゴンがありません。
      </div>
    );
  }

  const { items } = mapData;
  const invUnit = 1 / Math.max(pxPerUnit, 1e-6);
  const pinUnitScale = invUnit * 1.0;
  const hoveredItem = hoveredId !== null ? items.find((i) => i.district.id === hoveredId) : null;
  const allPinEntries = useMemo(() => {
    const entries = items.flatMap(({ district, pins }) =>
      pins.map((pin) => ({ district, pin }))
    );
    if (hoveredPinId !== null) {
      entries.sort((a, b) => Number(a.pin.id === hoveredPinId) - Number(b.pin.id === hoveredPinId));
    }
    return entries;
  }, [items, hoveredPinId]);

  const hoveredPinEntry = useMemo(() => {
    if (hoveredPinId === null) return null;
    return allPinEntries.find((entry) => entry.pin.id === hoveredPinId) ?? null;
  }, [allPinEntries, hoveredPinId]);

  const pinPopupPos = useMemo(() => {
    if (!hoveredPinEntry || !viewport || isDragging) return null;
    const sx = (hoveredPinEntry.pin.x - viewBox.x) * pxPerUnit + renderOffsetX;
    const sy = (hoveredPinEntry.pin.y - viewBox.y) * pxPerUnit + renderOffsetY;
    if (sx < -20 || sx > viewport.w + 20 || sy < -20 || sy > viewport.h + 20) {
      return null;
    }
    const showBelow = sy < 76;
    const halfClamp = Math.min(96, viewport.w / 2);
    const left = Math.min(Math.max(sx, halfClamp), Math.max(halfClamp, viewport.w - halfClamp));
    return {
      left,
      top: showBelow ? sy + 10 : sy - 38,
      transform: showBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
    };
  }, [hoveredPinEntry, viewport, isDragging, viewBox, pxPerUnit, renderOffsetX, renderOffsetY]);

  return (
    <div
      ref={containerRef}
      onDoubleClick={handleDoubleClick}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUpOrCancel}
      onPointerCancel={handlePointerUpOrCancel}
      onPointerLeave={handlePointerLeave}
      className={`relative h-full w-full overflow-hidden bg-[#f8fafc] touch-none select-none ${
        isDragging ? 'cursor-grabbing' : 'cursor-grab'
      }`}
      style={{
        backgroundImage:
          'radial-gradient(rgba(148, 163, 184, 0.25) 1px, transparent 1px)',
        backgroundSize: '20px 20px',
      }}
    >
      {viewport && (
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
          <g>
            {allPinEntries.map(({ district, pin }) => {
              const isPinHovered = hoveredPinId === pin.id;
              const scale = pinUnitScale * (isPinHovered ? 1.22 : 1);
              return (
                <g
                  key={`pin-${pin.id}`}
                  className="cursor-pointer"
                  transform={`translate(${pin.x}, ${pin.y}) scale(${scale})`}
                  onMouseEnter={() => {
                    setHoveredPinId(pin.id);
                    setHoveredId(district.id);
                  }}
                  onMouseLeave={() =>
                    setHoveredPinId((prev) => (prev === pin.id ? null : prev))
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDistrictSelect(district);
                  }}
                >
                  <circle cx="0" cy="-14" r="14" fill="transparent" />
                  <ellipse cx="0" cy="0" rx="5" ry="2.2" fill="rgba(15,23,42,0.28)" />
                  <path
                    d="M0,0 C-5,-7 -10,-12 -10,-18 A10,10 0 1,1 10,-18 C10,-12 5,-7 0,0 Z"
                    fill={pin.color ?? (isPinHovered ? '#ea580c' : '#f97316')}
                    stroke="#ffffff"
                    strokeWidth={isPinHovered ? 2.6 : 2.2}
                  />
                  <circle cx="0" cy="-18" r="3.6" fill="#ffffff" />
                </g>
              );
            })}
          </g>
        </svg>
      )}

      {/* 訪問地点ピンホバー時のカスタムポップアップ */}
      {hoveredPinEntry && pinPopupPos && (
        <div
          className="pointer-events-none absolute z-20 rounded-xl border border-orange-200 bg-white/95 px-2.5 py-1.5 shadow-lg backdrop-blur"
          style={{
            left: `${pinPopupPos.left}px`,
            top: `${pinPopupPos.top}px`,
            transform: pinPopupPos.transform,
          }}
        >
          <div className="flex items-start gap-1.5">
            <MapPin
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              style={{ color: hoveredPinEntry.pin.color ?? '#f97316' }}
            />
            <div className="min-w-0">
              <p className="line-clamp-2 max-w-[220px] text-xs font-extrabold leading-snug text-slate-900">
                {hoveredPinEntry.pin.name}
              </p>
              <div className="flex max-w-[220px] flex-wrap items-center gap-1.5">
                <span className="truncate text-[10px] font-semibold text-slate-500">
                  {hoveredPinEntry.district.name}
                </span>
                {hoveredPinEntry.pin.colorLabel && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-1.5 py-[1px] text-[9px] font-bold text-slate-700">
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: hoveredPinEntry.pin.color ?? '#f97316' }}
                    />
                    {hoveredPinEntry.pin.colorLabel}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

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
