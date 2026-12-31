import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  ExternalLink,
  Loader2,
  LocateFixed,
  MapPin,
  Move,
  Palette,
  Phone,
  Trash2,
  X,
} from 'lucide-react';
import type { ReverseGeocodeResult, SpotColor, SpotItem, SpotPhoto } from '../../shared/types';
import { api } from '../api/client';
import { useToast } from './Toast';

interface Props {
  open: boolean;
  mode: 'create' | 'edit';
  readOnly: boolean;
  projectId?: number;
  lat: number;
  lng: number;
  initialAddress?: string;
  initialColorId?: number | null;
  spotColors: SpotColor[];
  spot?: SpotItem | null;
  onClose: () => void;
  onSave: (formData: FormData) => Promise<void>;
  onDelete?: (spotId: number) => Promise<void>;
  onStartMove?: (spot: SpotItem) => void;
}

export function SpotDialog({
  open,
  mode,
  readOnly,
  projectId,
  lat,
  lng,
  initialAddress,
  initialColorId,
  spotColors,
  spot,
  onClose,
  onSave,
  onDelete,
  onStartMove,
}: Props) {
  const { showToast } = useToast();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [url, setUrl] = useState('');
  const [comment, setComment] = useState('');
  const [selectedColorId, setSelectedColorId] = useState<number | null>(null);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [existingPhotos, setExistingPhotos] = useState<SpotPhoto[]>([]);
  const [deletePhotoIds, setDeletePhotoIds] = useState<number[]>([]);
  const [newFiles, setNewFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [reverseGeocoding, setReverseGeocoding] = useState(false);
  const [pendingAddressOverwrite, setPendingAddressOverwrite] =
    useState<ReverseGeocodeResult | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoomPhotoUrl, setZoomPhotoUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const confirmDeleteRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setName(spot?.name ?? '');
    setAddress(mode === 'create' ? (initialAddress ?? '') : (spot?.address ?? ''));
    setPhone(spot?.phone ?? '');
    setUrl(spot?.url ?? '');
    setComment(spot?.comment ?? '');
    setSelectedColorId(
      mode === 'create' ? (initialColorId ?? null) : (spot?.colorId ?? null)
    );
    setColorPickerOpen(false);
    setExistingPhotos(spot?.photos ?? []);
    setDeletePhotoIds([]);
    setNewFiles([]);
    setReverseGeocoding(false);
    setPendingAddressOverwrite(null);
    setConfirmingDelete(false);
    setError(null);
    setZoomPhotoUrl(null);
  }, [open, spot, mode, initialAddress, initialColorId]);

  useEffect(() => {
    if (confirmingDelete) {
      confirmDeleteRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [confirmingDelete]);

  const newFilePreviews = useMemo(
    () => newFiles.map((file) => ({ file, url: URL.createObjectURL(file) })),
    [newFiles]
  );

  useEffect(() => {
    return () => {
      newFilePreviews.forEach((p) => URL.revokeObjectURL(p.url));
    };
  }, [newFilePreviews]);

  if (!open) return null;

  const visibleExistingPhotos = existingPhotos.filter((p) => !deletePhotoIds.includes(p.id));
  const activeSpotColor =
    selectedColorId !== null
      ? (spotColors.find((c) => c.id === selectedColorId) ?? null)
      : null;
  const activeColorHex = activeSpotColor?.color ?? '#ea580c';
  const activeColorLabel = activeSpotColor
    ? activeSpotColor.label || activeSpotColor.color
    : '標準';

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(e.target.files ?? []);
    if (selected.length === 0) return;
    setNewFiles((prev) => [...prev, ...selected].slice(0, 10));
    e.target.value = '';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly || submitting) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('訪問場所名を入力してください。');
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('name', trimmedName);
      formData.append('address', address.trim());
      formData.append('phone', phone.trim());
      formData.append('url', url.trim());
      formData.append('comment', comment.trim());
      formData.append('colorId', selectedColorId !== null ? String(selectedColorId) : '');
      if (mode === 'create') {
        formData.append('lat', String(lat));
        formData.append('lng', String(lng));
      } else if (deletePhotoIds.length > 0) {
        formData.append('deletePhotoIds', JSON.stringify(deletePhotoIds));
      }
      for (const file of newFiles) {
        formData.append('photos', file);
      }
      await onSave(formData);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存に失敗しました。');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!spot || !onDelete || readOnly || submitting) return;
    setError(null);
    setSubmitting(true);
    try {
      await onDelete(spot.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '削除に失敗しました。');
      setConfirmingDelete(false);
    } finally {
      setSubmitting(false);
    }
  };

  const applyReverseGeocodeResult = (result: ReverseGeocodeResult) => {
    setAddress(result.address);
    setPendingAddressOverwrite(null);
    const sourceLabel =
      result.source === 'polygon' ? '街区ポリゴンから' : '逆ジオコーディングで';
    showToast(`${sourceLabel}住所を取得しました`, 'success');
  };

  const handleReverseGeocode = async () => {
    if (readOnly || reverseGeocoding || submitting) return;
    setError(null);
    setPendingAddressOverwrite(null);
    setReverseGeocoding(true);
    try {
      const result = await api.reverseGeocode(lat, lng, projectId);
      const current = address.trim();
      if (!current) {
        applyReverseGeocodeResult(result);
      } else if (current === result.address) {
        showToast('現在の住所と同じ結果でした', 'info');
      } else {
        setPendingAddressOverwrite(result);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '住所の取得に失敗しました。';
      setError(message);
    } finally {
      setReverseGeocoding(false);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/55 backdrop-blur-sm sm:items-center sm:p-4"
        role="dialog"
        aria-modal="true"
      >
        <div className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl">
          {/* ヘッダー */}
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <MapPin
                className="h-5 w-5"
                style={{ color: activeColorHex }}
              />
              <h2 className="text-base font-bold text-slate-900">
                {mode === 'create'
                  ? '訪問地点を記録'
                  : readOnly
                    ? '訪問地点の詳細（ロケ完了・閲覧専用）'
                    : '訪問地点を編集'}
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              aria-label="閉じる"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* フォーム本体 */}
          <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
            <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
              {error && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-700">
                  {error}
                </div>
              )}

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setColorPickerOpen(true)}
                      disabled={readOnly || submitting}
                      aria-label="ピンの色を変更"
                      title={
                        readOnly
                          ? `ピンの色: ${activeColorLabel}`
                          : `ピンの色を変更（現在: ${activeColorLabel}）`
                      }
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 border-white shadow-sm ring-1 ring-slate-300 transition hover:scale-105 hover:ring-slate-400 active:scale-95 disabled:cursor-default disabled:hover:scale-100"
                      style={{ backgroundColor: activeColorHex }}
                    >
                      <MapPin className="h-4 w-4 text-white" />
                    </button>
                    <div className="text-xs text-slate-400">
                      緯度 {lat.toFixed(6)} / 経度 {lng.toFixed(6)}
                    </div>
                  </div>
                  {!readOnly && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleReverseGeocode}
                        disabled={reverseGeocoding || submitting}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-orange-200 bg-orange-50 px-2.5 py-1.5 text-xs font-bold text-orange-700 transition hover:bg-orange-100 disabled:opacity-50"
                      >
                        {reverseGeocoding ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <LocateFixed className="h-3.5 w-3.5" />
                        )}
                        緯度経度から住所取得
                      </button>
                      {mode === 'edit' && spot && onStartMove && (
                        <button
                          type="button"
                          onClick={() => onStartMove(spot)}
                          disabled={submitting}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-700 transition hover:bg-blue-100 disabled:opacity-50"
                        >
                          <Move className="h-3.5 w-3.5" />
                          地図上で位置を微調整
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {pendingAddressOverwrite && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                    <p className="font-bold">
                      取得した住所「{pendingAddressOverwrite.address}」で上書きしますか？
                    </p>
                    <p className="mt-0.5 text-[11px] text-amber-700">
                      取得元:{' '}
                      {pendingAddressOverwrite.source === 'polygon'
                        ? '街区ポリゴンデータ'
                        : 'Geolonia 逆ジオコーダー'}
                    </p>
                    <div className="mt-2 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setPendingAddressOverwrite(null)}
                        className="h-8 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        キャンセル
                      </button>
                      <button
                        type="button"
                        onClick={() => applyReverseGeocodeResult(pendingAddressOverwrite)}
                        className="h-8 rounded-lg bg-orange-500 px-3 text-xs font-bold text-white hover:bg-orange-600"
                      >
                        上書きする
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="spot-name" className="mb-1.5 block text-sm font-bold text-slate-700">
                  訪問場所名 <span className="text-red-500">*</span>
                </label>
                <input
                  id="spot-name"
                  type="text"
                  value={name}
                  readOnly={readOnly}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例: ヤッホーベーカリー、◯◯神社"
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 read-only:bg-slate-50"
                />
              </div>

              <div>
                <label htmlFor="spot-address" className="mb-1.5 block text-sm font-bold text-slate-700">
                  住所
                </label>
                <input
                  id="spot-address"
                  type="text"
                  value={address}
                  readOnly={readOnly}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="例: 千葉県柏市あけぼの1-2-3"
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 read-only:bg-slate-50"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label htmlFor="spot-phone" className="block text-sm font-bold text-slate-700">
                    電話番号
                  </label>
                  {phone.trim() && (
                    <a
                      href={`tel:${phone.trim().replace(/[^\d+*#]/g, '')}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-100"
                    >
                      <Phone className="h-3.5 w-3.5" />
                      電話をかける
                    </a>
                  )}
                </div>
                <input
                  id="spot-phone"
                  type="tel"
                  inputMode="tel"
                  value={phone}
                  readOnly={readOnly}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="例: 04-7100-0000"
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 read-only:bg-slate-50"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label htmlFor="spot-url" className="block text-sm font-bold text-slate-700">
                    URL
                  </label>
                  {/^https?:\/\/\S+/i.test(url.trim()) && (
                    <a
                      href={url.trim()}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-bold text-blue-700 hover:bg-blue-100"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      リンクを開く
                    </a>
                  )}
                </div>
                <input
                  id="spot-url"
                  type="url"
                  inputMode="url"
                  value={url}
                  readOnly={readOnly}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="例: https://example.com"
                  className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 read-only:bg-slate-50"
                />
              </div>

              <div>
                <label htmlFor="spot-comment" className="mb-1.5 block text-sm font-bold text-slate-700">
                  コメント
                </label>
                <textarea
                  id="spot-comment"
                  rows={3}
                  value={comment}
                  readOnly={readOnly}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="お店の特徴やロケの思い出メモなど"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-base text-slate-900 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 read-only:bg-slate-50"
                />
              </div>

              {/* 写真 */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-sm font-bold text-slate-700">写真（任意・複数枚可）</span>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-orange-200 bg-orange-50 px-3 py-1.5 text-xs font-bold text-orange-700 hover:bg-orange-100"
                    >
                      <Camera className="h-4 w-4" />
                      写真を追加
                    </button>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </div>

                {visibleExistingPhotos.length === 0 && newFilePreviews.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-4 text-center text-xs text-slate-400">
                    写真はまだ登録されていません
                  </p>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    {visibleExistingPhotos.map((photo) => (
                      <div
                        key={`existing-${photo.id}`}
                        className="group relative aspect-square overflow-hidden rounded-xl border border-slate-200 bg-slate-100"
                      >
                        <img
                          src={photo.url}
                          alt={photo.originalName}
                          onClick={() => setZoomPhotoUrl(photo.url)}
                          className="h-full w-full cursor-zoom-in object-cover"
                        />
                        {!readOnly && (
                          <button
                            type="button"
                            onClick={() => setDeletePhotoIds((prev) => [...prev, photo.id])}
                            className="absolute right-1 top-1 rounded-full bg-slate-900/70 p-1 text-white hover:bg-red-600"
                            aria-label="写真を削除"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                    {newFilePreviews.map((preview, idx) => (
                      <div
                        key={`new-${idx}-${preview.file.name}`}
                        className="relative aspect-square overflow-hidden rounded-xl border-2 border-orange-300 bg-orange-50"
                      >
                        <img
                          src={preview.url}
                          alt={preview.file.name}
                          onClick={() => setZoomPhotoUrl(preview.url)}
                          className="h-full w-full cursor-zoom-in object-cover"
                        />
                        <span className="absolute bottom-1 left-1 rounded bg-orange-500/90 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          新規
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setNewFiles((prev) => prev.filter((_, fileIdx) => fileIdx !== idx))
                          }
                          className="absolute right-1 top-1 rounded-full bg-slate-900/70 p-1 text-white hover:bg-red-600"
                          aria-label="追加を取り消し"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 削除確認ブロック */}
              {mode === 'edit' && !readOnly && confirmingDelete && (
                <div
                  ref={confirmDeleteRef}
                  className="rounded-xl border border-red-200 bg-red-50 p-3.5"
                >
                  <p className="text-sm font-bold text-red-900">この訪問地点を削除しますか？</p>
                  <p className="mt-0.5 text-xs text-red-700">登録済みの写真もあわせて削除されます。</p>
                  <div className="mt-3 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmingDelete(false)}
                      disabled={submitting}
                      className="h-9 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
                    >
                      やめる
                    </button>
                    <button
                      type="button"
                      onClick={handleDelete}
                      disabled={submitting}
                      className="h-9 rounded-lg bg-red-600 px-3 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-60"
                    >
                      {submitting ? '削除中...' : '削除する（OK）'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* フッター */}
            <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3.5">
              <div>
                {mode === 'edit' && !readOnly && !confirmingDelete && onDelete && (
                  <button
                    type="button"
                    onClick={() => setConfirmingDelete(true)}
                    disabled={submitting}
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-red-200 bg-white px-3.5 text-sm font-bold text-red-600 hover:bg-red-50 disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" />
                    削除
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={submitting}
                  className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                >
                  {readOnly ? '閉じる' : 'キャンセル'}
                </button>
                {!readOnly && (
                  <button
                    type="submit"
                    disabled={submitting}
                    className="h-10 rounded-xl bg-orange-500 px-5 text-sm font-extrabold text-white shadow-sm hover:bg-orange-600 disabled:opacity-60"
                  >
                    {submitting ? '保存中...' : mode === 'create' ? '登録する' : '更新する'}
                  </button>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>

      {/* ピン色選択サブダイアログ */}
      {colorPickerOpen && !readOnly && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="spot-color-picker-title"
          onClick={() => setColorPickerOpen(false)}
        >
          <div
            className="w-full max-w-xs overflow-hidden rounded-2xl bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <div className="flex items-center gap-2">
                <Palette className="h-4 w-4 text-orange-500" />
                <h3 id="spot-color-picker-title" className="text-sm font-bold text-slate-900">
                  ピンの色を選択
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setColorPickerOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                aria-label="閉じる"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[60vh] space-y-1.5 overflow-y-auto p-3">
              <button
                type="button"
                onClick={() => {
                  setSelectedColorId(null);
                  setColorPickerOpen(false);
                }}
                aria-pressed={selectedColorId === null}
                className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-bold transition ${
                  selectedColorId === null
                    ? 'border-orange-500 bg-orange-50 text-orange-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <span
                    className="h-4 w-4 shrink-0 rounded-full border border-white shadow-sm ring-1 ring-slate-200"
                    style={{ backgroundColor: '#ea580c' }}
                  />
                  <span className="truncate">標準</span>
                </span>
                {selectedColorId === null && (
                  <Check className="h-4 w-4 shrink-0 text-orange-600" />
                )}
              </button>

              {spotColors.map((sc) => {
                const active = selectedColorId === sc.id;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => {
                      setSelectedColorId(sc.id);
                      setColorPickerOpen(false);
                    }}
                    aria-pressed={active}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-bold transition ${
                      active
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="h-4 w-4 shrink-0 rounded-full border border-white shadow-sm ring-1 ring-black/10"
                        style={{ backgroundColor: sc.color }}
                      />
                      <span className="truncate">{sc.label || sc.color}</span>
                    </span>
                    {active && <Check className="h-4 w-4 shrink-0 text-white" />}
                  </button>
                );
              })}
            </div>

            <div className="flex justify-end border-t border-slate-100 bg-slate-50 px-4 py-2.5">
              <button
                type="button"
                onClick={() => setColorPickerOpen(false)}
                className="h-8 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                キャンセル
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 写真拡大モーダル */}
      {zoomPhotoUrl && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-4"
          onClick={() => setZoomPhotoUrl(null)}
        >
          <button
            type="button"
            onClick={() => setZoomPhotoUrl(null)}
            className="absolute right-4 top-4 rounded-full bg-white/20 p-2 text-white hover:bg-white/30"
            aria-label="閉じる"
          >
            <X className="h-6 w-6" />
          </button>
          <img
            src={zoomPhotoUrl}
            alt="拡大表示"
            className="max-h-[90vh] max-w-full rounded-lg object-contain shadow-2xl"
          />
        </div>
      )}
    </>
  );
}
