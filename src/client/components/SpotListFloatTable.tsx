import { useMemo, useState } from 'react';
import { Camera, ChevronDown, ChevronUp, List, MapPin, Search, X } from 'lucide-react';
import type { SpotItem } from '../../shared/types';

interface Props {
  spots: SpotItem[];
  selectedSpotId: number | null;
  onSelectSpot: (spot: SpotItem) => void;
}

export function SpotListFloatTable({ spots, selectedSpotId, onSelectSpot }: Props) {
  const [open, setOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 640 : true
  );
  const [query, setQuery] = useState('');

  const filteredSpots = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return spots;
    return spots.filter(
      (spot) =>
        spot.name.toLowerCase().includes(q) || spot.address.toLowerCase().includes(q)
    );
  }, [spots, query]);

  const showSearch = spots.length >= 6;
  const isFiltered = query.trim().length > 0;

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
                          <p
                            className={`line-clamp-2 text-xs font-bold leading-snug ${
                              isSelected ? 'text-orange-950' : 'text-slate-900'
                            }`}
                          >
                            {spot.name}
                          </p>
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
