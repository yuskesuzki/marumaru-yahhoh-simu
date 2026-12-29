import { useState } from 'react';
import { Loader2, Printer, X } from 'lucide-react';
import type {
  PdfExportOptions,
  PdfGridOption,
  PdfOrientation,
  PdfPaperSize,
} from '../../shared/types';

interface Props {
  open: boolean;
  projectName: string;
  districtCount: number;
  onClose: () => void;
  onExport: (options: PdfExportOptions) => Promise<void>;
}

function recommendedGridLabel(districtCount: number): string {
  if (districtCount <= 50) return '1×1（1枚）';
  if (districtCount <= 150) return '2×2（最大4枚）';
  if (districtCount <= 350) return '3×3（最大9枚）';
  return '4×4（最大16枚）';
}

export function PdfExportDialog({
  open,
  projectName,
  districtCount,
  onClose,
  onExport,
}: Props) {
  const [paperSize, setPaperSize] = useState<PdfPaperSize>('A4');
  const [orientation, setOrientation] = useState<PdfOrientation>('auto');
  const [grid, setGrid] = useState<PdfGridOption>('auto');
  const [includeIndex, setIncludeIndex] = useState(true);
  const [exporting, setExporting] = useState(false);

  if (!open) return null;

  const isMultiPageCandidate = grid !== '1x1' && !(grid === 'auto' && districtCount <= 50);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (exporting) return;
    setExporting(true);
    try {
      await onExport({ paperSize, orientation, grid, includeIndex });
      onClose();
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdf-export-title"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <Printer className="h-5 w-5 text-orange-500" />
            <h2 id="pdf-export-title" className="text-base font-bold text-slate-900">
              印刷用 PDF 出力
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={exporting}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="閉じる"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4 text-sm">
          <p className="text-slate-600">
            <strong>{projectName}</strong>（全 {districtCount} 街区）の街区地図をベクターPDFで出力します。
          </p>

          {/* 用紙サイズ */}
          <div>
            <span className="mb-1.5 block text-xs font-bold text-slate-700">用紙サイズ</span>
            <div className="grid grid-cols-2 gap-2">
              {(['A4', 'A3'] as const).map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => setPaperSize(size)}
                  className={`h-10 rounded-xl border text-sm font-bold transition ${
                    paperSize === size
                      ? 'border-orange-500 bg-orange-50 text-orange-700'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {size}
                </button>
              ))}
            </div>
          </div>

          {/* 向き */}
          <div>
            <span className="mb-1.5 block text-xs font-bold text-slate-700">用紙の向き</span>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ['auto', '自動'],
                  ['portrait', '縦'],
                  ['landscape', '横'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setOrientation(val)}
                  className={`h-10 rounded-xl border text-xs font-bold transition sm:text-sm ${
                    orientation === val
                      ? 'border-orange-500 bg-orange-50 text-orange-700'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* 分割数 */}
          <div>
            <label htmlFor="pdf-grid" className="mb-1.5 block text-xs font-bold text-slate-700">
              分割数（貼り合わせ印刷用）
            </label>
            <select
              id="pdf-grid"
              value={grid}
              onChange={(e) => setGrid(e.target.value as PdfGridOption)}
              className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 outline-none focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20"
            >
              <option value="auto">自動推奨: {recommendedGridLabel(districtCount)}</option>
              <option value="1x1">1×1（1枚に全体収め）</option>
              <option value="2x2">2×2（最大4枚に分割）</option>
              <option value="3x3">3×3（最大9枚に分割）</option>
              <option value="4x4">4×4（最大16枚に分割）</option>
            </select>
            <p className="mt-1 text-[11px] text-slate-500">
              ※ 街区が一切含まれない空白タイルは自動で省略されます。
            </p>
          </div>

          {/* 全体索引図オプション */}
          {isMultiPageCandidate && (
            <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <input
                type="checkbox"
                checked={includeIndex}
                onChange={(e) => setIncludeIndex(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-orange-600 focus:ring-orange-500"
              />
              <div>
                <p className="text-xs font-bold text-slate-900">
                  1ページ目に全体索引図（グリッド番号付き）を付ける
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500">
                  各分割ページには貼り合わせ用の重複余白（のりしろ5%）と隣接ページ案内が入ります。
                </p>
              </div>
            </label>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-slate-100 bg-slate-50 px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            disabled={exporting}
            className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            キャンセル
          </button>
          <button
            type="submit"
            disabled={exporting}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-orange-500 px-5 text-sm font-extrabold text-white shadow-sm hover:bg-orange-600 disabled:opacity-60"
          >
            {exporting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                生成中...
              </>
            ) : (
              <>
                <Printer className="h-4 w-4" />
                PDFを出力
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
