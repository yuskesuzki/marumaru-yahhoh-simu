import { useMemo, useState } from 'react';
import { Check, MapPin, Shuffle, Sparkles, X } from 'lucide-react';
import type { DistrictSummary } from '../../shared/types';

type LotteryPhase = 'idle' | 'shuffling' | 'revealed';

interface Props {
  open: boolean;
  districts: DistrictSummary[];
  onClose: () => void;
  onConfirm: (district: DistrictSummary) => Promise<void>;
  onCancelSelected: (district: DistrictSummary) => Promise<void>;
}

const SHUFFLE_CLASSES = ['shuffle-a', 'shuffle-b', 'shuffle-c', 'shuffle-d', 'shuffle-e'];

export function LocationLotteryDialog({
  open,
  districts,
  onClose,
  onConfirm,
  onCancelSelected,
}: Props) {
  const [phase, setPhase] = useState<LotteryPhase>('idle');
  const [picked, setPicked] = useState<DistrictSummary | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancelingId, setCancelingId] = useState<number | null>(null);

  const unvisitedDistricts = useMemo(
    () => districts.filter((d) => d.status === 'unvisited'),
    [districts]
  );
  const selectedDistricts = useMemo(
    () => districts.filter((d) => d.status === 'selected'),
    [districts]
  );
  const completedDistricts = useMemo(
    () => districts.filter((d) => d.status === 'completed'),
    [districts]
  );

  if (!open) return null;

  const resetAndClose = () => {
    if (submitting) return;
    setPhase('idle');
    setPicked(null);
    setFlipped(false);
    onClose();
  };

  const handleStartShuffle = () => {
    if (unvisitedDistricts.length === 0) return;
    setPicked(null);
    setFlipped(false);
    setPhase('shuffling');
  };

  const handlePickCard = () => {
    if (phase !== 'shuffling' || unvisitedDistricts.length === 0) return;
    const randomIndex = Math.floor(Math.random() * unvisitedDistricts.length);
    const winner = unvisitedDistricts[randomIndex];
    setPicked(winner);
    setPhase('revealed');
    // 次フレームでフリップを開始して確実に3Dアニメーションを見せる
    window.requestAnimationFrame(() => {
      window.setTimeout(() => setFlipped(true), 40);
    });
  };

  const handleConfirm = async () => {
    if (!picked || submitting) return;
    setSubmitting(true);
    try {
      await onConfirm(picked);
      setPhase('idle');
      setPicked(null);
      setFlipped(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelSelectedClick = async (district: DistrictSummary) => {
    if (cancelingId !== null || submitting) return;
    setCancelingId(district.id);
    try {
      await onCancelSelected(district);
    } finally {
      setCancelingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="lottery-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl">
        {/* ヘッダー */}
        <div className="flex items-center justify-between border-b border-amber-200/80 bg-gradient-to-r from-orange-500 to-amber-500 px-5 py-3.5 text-white">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5" />
            <h2 id="lottery-title" className="text-lg font-extrabold tracking-wide">
              ロケ地決定！
            </h2>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            disabled={submitting}
            className="rounded-lg p-1.5 text-white/90 transition hover:bg-white/20 disabled:opacity-50"
            aria-label="閉じる"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 本文 */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6">
          {unvisitedDistricts.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-emerald-300 bg-emerald-50/70 px-6 py-10 text-center">
              <MapPin className="mb-3 h-10 w-10 text-emerald-500" />
              <p className="text-base font-bold text-emerald-900">
                未ロケの街区が残っていません！
              </p>
              <p className="mt-1 text-sm text-emerald-700">
                すべての街区が決定済み・またはロケ完了済みです。
              </p>
            </div>
          ) : (
            <div className="flex flex-col items-center">
              {/* ステータス案内 */}
              <div className="mb-4 flex items-center gap-2 rounded-full bg-orange-50 px-4 py-1.5 text-sm font-semibold text-orange-800">
                <span>山札の残り</span>
                <span className="rounded-full bg-orange-500 px-2.5 py-0.5 text-xs font-extrabold text-white">
                  {unvisitedDistricts.length} 街区
                </span>
              </div>

              {/* トランプ表示エリア */}
              <div className="relative flex h-64 w-full items-center justify-center sm:h-72">
                {phase === 'idle' && (
                  <div className="relative h-52 w-36 sm:h-56 sm:w-40">
                    {[4, 3, 2, 1, 0].map((offset) => (
                      <div
                        key={offset}
                        className="playing-card-pattern absolute inset-0 rounded-2xl border-4 border-white shadow-lg"
                        style={{
                          transform: `translate(${offset * 2}px, ${-offset * 2.5}px) rotate(${(offset - 2) * 1.4}deg)`,
                        }}
                      >
                        {offset === 4 && (
                          <div className="flex h-full flex-col items-center justify-center p-3 text-center text-white">
                            <div className="rounded-xl border-2 border-white/70 bg-red-800/80 px-3 py-2 shadow-inner">
                              <div className="text-[11px] font-bold tracking-widest opacity-90">
                                YAHOO!
                              </div>
                              <div className="mt-0.5 text-xl font-black">
                                {unvisitedDistricts.length}
                              </div>
                              <div className="text-[10px] font-medium opacity-90">街区</div>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {phase === 'shuffling' && (
                  <button
                    type="button"
                    onClick={handlePickCard}
                    className="group relative flex h-56 w-64 cursor-pointer items-center justify-center focus:outline-none sm:w-80"
                    aria-label="シャッフル中のトランプをクリックしてめくる"
                  >
                    {SHUFFLE_CLASSES.map((cls, i) => (
                      <div
                        key={cls}
                        className={`playing-card-pattern absolute h-48 w-32 rounded-2xl border-4 border-white shadow-xl transition group-hover:brightness-110 sm:h-52 sm:w-36 ${cls}`}
                        style={{ animationDelay: `${i * 0.04}s` }}
                      >
                        <div className="flex h-full items-center justify-center">
                          <span className="rounded-full border border-white/60 bg-red-900/75 px-2.5 py-1 text-xs font-extrabold tracking-wider text-white">
                            TAP!
                          </span>
                        </div>
                      </div>
                    ))}
                  </button>
                )}

                {phase === 'revealed' && picked && (
                  <div className="card-scene h-56 w-44 sm:h-60 sm:w-48">
                    <div className={`card-inner ${flipped ? 'is-flipped' : ''}`}>
                      {/* 裏面 */}
                      <div className="card-face playing-card-pattern flex items-center justify-center rounded-2xl border-4 border-white shadow-xl">
                        <span className="text-lg font-black tracking-widest text-white">?</span>
                      </div>
                      {/* 表面（決定街区） */}
                      <div className="card-face card-face-back flex flex-col items-center justify-between rounded-2xl border-4 border-red-500 bg-gradient-to-b from-white to-amber-50 p-4 shadow-2xl">
                        <div className="flex w-full items-center justify-between text-xs font-black text-red-600">
                          <span>♥ LOC</span>
                          <span>YAHOO!</span>
                        </div>
                        <div className="my-auto flex flex-col items-center text-center">
                          <span className="mb-1.5 rounded-full bg-red-100 px-2.5 py-0.5 text-[11px] font-bold text-red-700">
                            次のロケ地
                          </span>
                          <p className="break-words text-2xl font-black leading-tight text-slate-900 sm:text-3xl">
                            {picked.name}
                          </p>
                        </div>
                        <div className="flex w-full items-center justify-between text-xs font-black text-red-600">
                          <span>YAHOO!</span>
                          <span>LOC ♥</span>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* 操作ボタンエリア */}
              <div className="mt-2 flex w-full flex-col items-center gap-3">
                {phase === 'idle' && (
                  <button
                    type="button"
                    onClick={handleStartShuffle}
                    className="inline-flex h-12 w-full max-w-xs items-center justify-center gap-2 rounded-xl bg-orange-500 px-6 text-base font-extrabold text-white shadow-md transition hover:bg-orange-600 active:scale-[0.98]"
                  >
                    <Shuffle className="h-5 w-5" />
                    シャッフル開始
                  </button>
                )}

                {phase === 'shuffling' && (
                  <p className="animate-pulse rounded-xl bg-amber-100 px-4 py-2.5 text-center text-sm font-bold text-amber-900">
                    シャッフル中のトランプをタップしてめくろう！
                  </p>
                )}

                {phase === 'revealed' && picked && (
                  <div className="flex w-full max-w-sm items-center gap-3">
                    <button
                      type="button"
                      onClick={resetAndClose}
                      disabled={submitting}
                      className="inline-flex h-12 flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                    >
                      キャンセル
                    </button>
                    <button
                      type="button"
                      onClick={handleConfirm}
                      disabled={submitting}
                      className="inline-flex h-12 flex-1 items-center justify-center gap-1.5 rounded-xl bg-red-600 px-4 text-sm font-extrabold text-white shadow-md transition hover:bg-red-700 active:scale-[0.98] disabled:opacity-60"
                    >
                      <Check className="h-4 w-4" />
                      {submitting ? '保存中...' : '確定'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* すでに巡った街区／決定済み街区一覧 */}
          <div className="mt-6 space-y-4 border-t border-slate-200 pt-5">
            {selectedDistricts.length > 0 && (
              <div>
                <h3 className="mb-2 flex items-center gap-2 text-xs font-bold text-slate-600">
                  <span className="h-2.5 w-2.5 rounded-full bg-red-500" />
                  現在ロケ地として決定済み（{selectedDistricts.length}）
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {selectedDistricts.map((d) => (
                    <span
                      key={d.id}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 py-1 pl-2.5 pr-1 text-xs font-semibold text-red-800"
                    >
                      <span>{d.name}</span>
                      <button
                        type="button"
                        onClick={() => handleCancelSelectedClick(d)}
                        disabled={cancelingId !== null || submitting}
                        className="rounded p-0.5 text-red-600 transition hover:bg-red-200/70 hover:text-red-900 disabled:opacity-40"
                        aria-label={`${d.name}のロケ決定を取り消す`}
                        title="決定を取り消す"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div>
              <h3 className="mb-2 flex items-center gap-2 text-xs font-bold text-slate-600">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
                すでにロケ地として巡った街区（{completedDistricts.length}）
              </h3>
              {completedDistricts.length === 0 ? (
                <p className="text-xs text-slate-400">まだロケ完了した街区はありません。</p>
              ) : (
                <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto pr-1">
                  {completedDistricts.map((d) => (
                    <span
                      key={d.id}
                      className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800"
                    >
                      {d.name}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
