import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Loader2, Palette, Plus, Trash2, X } from 'lucide-react';
import type { SpotColor } from '../../shared/types';

const MAX_SPOT_COLORS = 20;
const MAX_LABEL_LENGTH = 30;

const SUGGESTED_COLORS = [
  '#ec4899', // ピンク
  '#06b6d4', // シアン
  '#f97316', // オレンジ
  '#14b8a6', // ティール
  '#6366f1', // インディゴ
  '#84cc16', // ライム
  '#64748b', // スレート
  '#e11d48', // ローズ
  '#0ea5e9', // スカイ
  '#d946ef', // フューシャ
  '#10b981', // エメラルド
  '#f59e0b', // アンバー
  '#ef4444', // 赤
  '#3b82f6', // 青
  '#22c55e', // 緑
  '#eab308', // 黄
  '#a855f7', // 紫
];

interface EditableColorRow {
  key: string;
  id?: number;
  color: string;
  label: string;
}

interface Props {
  open: boolean;
  spotColors: SpotColor[];
  spotCountByColorId: Map<number, number>;
  onClose: () => void;
  onSave: (colors: Array<{ id?: number; color: string; label: string }>) => Promise<void>;
}

let nextTempKey = 1;

export function SpotColorsDialog({
  open,
  spotColors,
  spotCountByColorId,
  onClose,
  onSave,
}: Props) {
  const [rows, setRows] = useState<EditableColorRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRows(
      spotColors.map((sc) => ({
        key: `existing-${sc.id}`,
        id: sc.id,
        color: sc.color,
        label: sc.label,
      }))
    );
    setSaving(false);
    setError(null);
  }, [open, spotColors]);

  const deletedInUseCount = useMemo(() => {
    const keptIds = new Set(rows.map((r) => r.id).filter((id): id is number => id !== undefined));
    let affected = 0;
    for (const sc of spotColors) {
      if (!keptIds.has(sc.id)) {
        affected += spotCountByColorId.get(sc.id) ?? 0;
      }
    }
    return affected;
  }, [rows, spotColors, spotCountByColorId]);

  if (!open) return null;

  const handleAddRow = () => {
    if (rows.length >= MAX_SPOT_COLORS) return;
    const used = new Set(rows.map((r) => r.color.toLowerCase()));
    const picked =
      SUGGESTED_COLORS.find((c) => !used.has(c.toLowerCase())) ??
      SUGGESTED_COLORS[rows.length % SUGGESTED_COLORS.length];
    setRows((prev) => [
      ...prev,
      {
        key: `new-${nextTempKey++}`,
        color: picked,
        label: '',
      },
    ]);
    setError(null);
  };

  const handleUpdateRow = (key: string, patch: Partial<Pick<EditableColorRow, 'color' | 'label'>>) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    setError(null);
  };

  const handleRemoveRow = (key: string) => {
    if (rows.length <= 1) return;
    setRows((prev) => prev.filter((r) => r.key !== key));
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    if (rows.length === 0) {
      setError('ピンの色は最低1色以上必要です。');
      return;
    }
    for (const row of rows) {
      if (!/^#[0-9a-fA-F]{6}$/.test(row.color)) {
        setError('有効なカラーコードを指定してください。');
        return;
      }
      if (Array.from(row.label.trim()).length > MAX_LABEL_LENGTH) {
        setError(`ラベルは${MAX_LABEL_LENGTH}文字以内で入力してください。`);
        return;
      }
    }

    setSaving(true);
    setError(null);
    try {
      await onSave(
        rows.map((row) => ({
          ...(row.id !== undefined ? { id: row.id } : {}),
          color: row.color.toLowerCase(),
          label: row.label.trim(),
        }))
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '色・ラベル設定の保存に失敗しました。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="spot-colors-dialog-title"
    >
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[88vh] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
      >
        {/* ヘッダー */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
          <div className="flex items-center gap-2 text-slate-800">
            <Palette className="h-5 w-5 text-orange-500" />
            <h3 id="spot-colors-dialog-title" className="text-base font-bold text-slate-900">
              ピンの色・ラベル設定
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 disabled:opacity-50"
            aria-label="閉じる"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* 本体 */}
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          <p className="text-xs leading-relaxed text-slate-500">
            このプロジェクトで使う訪問地点ピンの色とラベルを編集できます（{rows.length} / {MAX_SPOT_COLORS} 色）。
          </p>

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
              {error}
            </div>
          )}

          {deletedInUseCount > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>
                削除する色が設定された訪問地点（{deletedInUseCount} 件）は、保存後に標準色（オレンジ）へ戻ります。
              </span>
            </div>
          )}

          <ul className="space-y-2">
            {rows.map((row, idx) => {
              const count = row.id !== undefined ? (spotCountByColorId.get(row.id) ?? 0) : 0;
              return (
                <li
                  key={row.key}
                  className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2"
                >
                  <label
                    className="relative flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-slate-300 shadow-sm"
                    style={{ backgroundColor: row.color }}
                    title={`色 #${idx + 1} を変更 (${row.color})`}
                  >
                    <input
                      type="color"
                      value={row.color}
                      disabled={saving}
                      onChange={(e) => handleUpdateRow(row.key, { color: e.target.value })}
                      className="h-12 w-12 cursor-pointer opacity-0"
                      aria-label={`色 ${idx + 1} のカラーコード`}
                    />
                  </label>
                  <input
                    type="text"
                    value={row.label}
                    maxLength={MAX_LABEL_LENGTH}
                    disabled={saving}
                    onChange={(e) => handleUpdateRow(row.key, { label: e.target.value })}
                    placeholder="ラベル（任意・例: グルメ）"
                    aria-label={`色 ${idx + 1} のラベル`}
                    className="h-9 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 disabled:opacity-60"
                  />
                  {count > 0 && (
                    <span className="shrink-0 rounded-full bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-500 border border-slate-200">
                      {count}件
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => handleRemoveRow(row.key)}
                    disabled={saving || rows.length <= 1}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-30"
                    aria-label={`色 ${idx + 1} を削除`}
                    title={rows.length <= 1 ? '最低1色必要です' : 'この色を削除'}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              );
            })}
          </ul>

          <button
            type="button"
            onClick={handleAddRow}
            disabled={saving || rows.length >= MAX_SPOT_COLORS}
            className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 bg-white text-xs font-bold text-slate-700 transition hover:border-orange-400 hover:bg-orange-50 hover:text-orange-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            色を追加
          </button>
        </div>

        {/* フッター */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            キャンセル
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-orange-500 px-5 text-sm font-extrabold text-white shadow-sm hover:bg-orange-600 disabled:opacity-60"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {saving ? '保存中...' : '保存'}
          </button>
        </div>
      </form>
    </div>
  );
}
