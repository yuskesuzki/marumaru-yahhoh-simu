import { useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

interface Props {
  open: boolean;
  projectName: string;
  spotCount: number;
  onClose: () => void;
  onConfirm: (deleteSpots: boolean) => Promise<void>;
}

export function ResetConfirmDialog({ open, projectName, spotCount, onClose, onConfirm }: Props) {
  const [deleteSpots, setDeleteSpots] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const handleClose = () => {
    if (submitting) return;
    setDeleteSpots(false);
    onClose();
  };

  const handleConfirm = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onConfirm(deleteSpots);
      setDeleteSpots(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2 text-amber-600">
            <AlertTriangle className="h-5 w-5" />
            <h2 className="text-base font-bold text-slate-900">ロケ地リセット</h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="閉じる"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4 text-sm text-slate-700">
          <p>
            <strong>{projectName}</strong> のすべての街区（赤・緑）を未ロケ（灰色）に戻します。
          </p>

          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 transition hover:border-slate-300">
            <input
              type="checkbox"
              checked={deleteSpots}
              onChange={(e) => setDeleteSpots(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-red-600 focus:ring-red-500"
            />
            <div>
              <p className="font-semibold text-slate-900">
                記録済みの訪問地点と写真もあわせて削除する
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {spotCount > 0
                  ? `現在 ${spotCount} 件の訪問地点が記録されています。チェックを入れない場合は保持されます。`
                  : '現在、記録済みの訪問地点はありません。'}
              </p>
            </div>
          </label>

          {deleteSpots && spotCount > 0 && (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">
              注意: 削除した訪問地点と写真は元に戻せません。
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 bg-slate-50 px-5 py-3.5">
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            キャンセル
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={submitting}
            className={`h-10 rounded-xl px-4 text-sm font-bold text-white shadow-sm disabled:opacity-60 ${
              deleteSpots ? 'bg-red-600 hover:bg-red-700' : 'bg-amber-600 hover:bg-amber-700'
            }`}
          >
            {submitting ? 'リセット中...' : 'リセットを実行'}
          </button>
        </div>
      </div>
    </div>
  );
}
