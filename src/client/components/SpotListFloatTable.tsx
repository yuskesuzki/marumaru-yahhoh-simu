import { useEffect, useMemo, useState } from 'react';
import { Camera, ChevronDown, ChevronUp, List, MapPin, Search, X } from 'lucide-react';
import type { SpotColor, SpotItem } from '../../shared/types';

interface Props {
  spots: SpotItem[];
  spotColors: SpotColor[];
  selectedSpotId: number | null;
  onSelectSpot: (spot: SpotItem) => void;
}

const UNASSIGNED_KEY = 'unassigned';

export function SpotListFloatTable({
  spots,
  spotColors,
  selectedSpotId,
  onSelectSpot,
}: Props) {
  const [open, setOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 640 : true
  );
  const [query, setQuery] = useState('');
  const [selectedColorKeys, setSelectedColorKeys] = useState<string[]>([]);

  const colorCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const spot of spots) {
      const key = spot.colorId !== null ? String(spot.colorId) : UNASSIGNED_KEY;
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [spots]);

  const unassignedCount = colorCounts.get(UNASSIGNED_KEY) ?? 0;

  // 色削除等で無効になった色フィルターキーを自動解除
  useEffect(() => {
    if (selectedColorKeys.length === 0) return;
    const valid = new Set(spotColors.map((c) => String(c.id)));
    if (unassignedCount > 0) valid.add(UNASSIGNED_KEY);
    const next = selectedColorKeys.filter((k) => valid.has(k));
    if (next.length !== selectedColorKeys.length) {
      setSelectedColorKeys(next);
    }
  }, [selectedColorKeys, spotColors, unassignedCount]);

  const filteredSpots = useMemo(() => {
    const q = query.trim().toLowerCase();
    return spots.filter((spot) => {
      if (selectedColorKeys.length > 0) {
        const key = spot.colorId !== null ? String(spot.colorId) : UNASSIGNED_KEY;
        if (!selectedColorKeys.includes(key)) return false;
      }
      if (q) {
        const hit =
          spot.name.toLowerCase().includes(q) || spot.address.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [spots, query, selectedColorKeys]);

  const showSearch = spots.length >= 6;
  const isFiltered = query.trim().length > 0 || selectedColorKeys.length > 0;

  const toggleColorKey = (key: string) => {
    setSelectedColorKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  return (
    <div
      className="absolute left-3 top-[60px] z-10 flex max-h-[calc(100%-7.75rem)] flex-col"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white/95 px-3 text-xs font-bold text-slate-800 shadow-md backdrop-blur transition hover:bg-slate-50 active:scale-[0.98]"
          aria-label="訪問地一覧を展開"
        >
          <List className="h-4 w-4 text-orange-500" />
          <span>訪問地一覧</span>
          <span className="rounded-full bg-orange-100 px-1.5 py-0.5 text-[10px] font-extrabold text-orange-700">
            {spots.length}
          </span>
          <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
        </button>
      ) : (
        <section
          aria-label="登録済み訪問地一覧"
          className="flex max-h-full w-[min(25rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white/95 shadow-xl backdrop-blur"
        >
          {/* ヘッダー */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <MapPin className="h-4 w-4 shrink-0 text-orange-500" />
              <h2 className="truncate text-xs font-extrabold text-slate-900">訪問地一覧</h2>
              <span className="shrink-0 rounded-full bg-orange-100 px-1.5 py-0.5 text-[10px] font-extrabold text-orange-700">
                {isFiltered ? `${filteredSpots.length} / ${spots.length}` : spots.length}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-700"
              aria-label="訪問地一覧を折りたたむ"
              title="折りたたむ"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
          </div>

          {/* ピン色フィルターバー（Issue #22、複数選択時は OR 条件） */}
          {(spotColors.length > 0 || unassignedCount > 0) && spots.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-slate-100 px-2.5 py-1.5">
              <button
                type="button"
                onClick={() => setSelectedColorKeys([])}
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold transition ${
                  selectedColorKeys.length === 0
                    ? 'bg-slate-800 text-white'
                    : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                すべて
              </button>
              {spotColors.map((sc) => {
                const key = String(sc.id);
                const count = colorCounts.get(key) ?? 0;
                const active = selectedColorKeys.includes(key);
                return (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => toggleColorKey(key)}
                    aria-pressed={active}
                    title={sc.label || sc.color}
                    className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-bold transition ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white shadow-sm'
                        : count > 0
                          ? 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          : 'border-slate-100 bg-slate-50 text-slate-400 hover:bg-slate-100'
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full border border-white/80"
                      style={{ backgroundColor: sc.color }}
                    />
                    {sc.label && <span className="max-w-[5rem] truncate">{sc.label}</span>}
                    <span className={active ? 'text-white/80' : 'text-slate-400'}>{count}</span>
                  </button>
                );
              })}
              {unassignedCount > 0 && (
                <button
                  type="button"
                  onClick={() => toggleColorKey(UNASSIGNED_KEY)}
                  aria-pressed={selectedColorKeys.includes(UNASSIGNED_KEY)}
                  title="標準色（未分類）"
                  className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-bold transition ${
                    selectedColorKeys.includes(UNASSIGNED_KEY)
                      ? 'border-orange-500 bg-orange-500 text-white shadow-sm'
                      : 'border-orange-200 bg-orange-50 text-orange-800 hover:bg-orange-100'
                  }`}
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full border border-white/80"
                    style={{ backgroundColor: '#ea580c' }}
                  />
                  <span>標準</span>
                  <span
                    className={
                      selectedColorKeys.includes(UNASSIGNED_KEY)
                        ? 'text-white/80'
                        : 'text-orange-600'
                    }
                  >
                    {unassignedCount}
                  </span>
                </button>
              )}
            </div>
          )}

          {/* 絞り込み検索（6件以上時） */}
          {showSearch && (
            <div className="shrink-0 border-b border-slate-100 px-2.5 py-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="タイトル・住所で絞り込み"
                  aria-label="訪問地をタイトルまたは住所で絞り込み"
                  className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-7 text-xs text-slate-800 outline-none focus:border-orange-500 focus:bg-white focus:ring-2 focus:ring-orange-500/20"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-600"
                    aria-label="絞り込みをクリア"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* テーブル本体 */}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {spots.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs font-medium text-slate-400">
                まだ訪問地が登録されていません
              </p>
            ) : filteredSpots.length === 0 ? (
              <p className="px-3 py-6 text-center text-xs font-medium text-slate-400">
                該当する訪問地がありません
              </p>
            ) : (
              <table className="w-full border-collapse text-left">
                <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50/95 text-[11px] font-bold text-slate-600">
                  <tr>
                    <th className="w-14 px-2 py-1.5 text-center">写真</th>
                    <th className="px-2 py-1.5">タイトル</th>
                    <th className="px-2 py-1.5">住所</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSpots.map((spot) => {
                    const isSelected = selectedSpotId === spot.id;
                    const firstPhoto = spot.photos[0];
                    const extraPhotos = spot.photos.length - 1;
                    const trimmedAddress = spot.address.trim();

                    return (
                      <tr
                        key={spot.id}
                        tabIndex={0}
                        onClick={() => onSelectSpot(spot)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectSpot(spot);
                          }
                        }}
                        className={`cursor-pointer transition focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-orange-500 ${
                          isSelected
                            ? 'bg-orange-50 hover:bg-orange-100/80'
                            : 'hover:bg-slate-50'
                        }`}
                        title={`「${spot.name}」の位置へ移動`}
                      >
                        <td className="w-14 px-2 py-2 align-middle">
                          {firstPhoto ? (
                            <div className="relative h-11 w-11">
                              <img
                                src={firstPhoto.url}
                                alt={spot.name}
                                loading="lazy"
                                className="h-11 w-11 rounded-lg border border-slate-200 object-cover"
                              />
                              {extraPhotos > 0 && (
                                <span className="absolute -bottom-1 -right-1 rounded-full border border-white bg-slate-800/90 px-1 py-[1px] text-[9px] font-bold leading-tight text-white shadow">
                                  +{extraPhotos}
                                </span>
                              )}
                            </div>
                          ) : (
                            <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 text-slate-300">
                              <Camera className="h-4 w-4" />
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-2 align-middle">
                          <div className="flex items-start gap-1.5">
                            <span
                              className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full border border-white shadow-sm"
                              style={{ backgroundColor: spot.color ?? '#ea580c' }}
                              title={spot.colorLabel || (spot.color ? spot.color : '標準色')}
                            />
                            <div className="min-w-0">
                              <p
                                className={`line-clamp-2 text-xs font-bold leading-snug ${
                                  isSelected ? 'text-orange-950' : 'text-slate-900'
                                }`}
                              >
                                {spot.name}
                              </p>
                              {spot.colorLabel && (
                                <p className="mt-0.5 truncate text-[10px] font-semibold text-slate-500">
                                  {spot.colorLabel}
                                </p>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-2 py-2 align-middle">
                          {trimmedAddress ? (
                            <p className="line-clamp-2 text-[11px] leading-snug text-slate-600">
                              {trimmedAddress}
                            </p>
                          ) : (
                            <p className="text-[11px] text-slate-400">未登録</p>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
