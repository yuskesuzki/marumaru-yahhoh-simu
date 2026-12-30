import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowLeftRight,
  Crosshair,
  Download,
  Flag,
  List,
  Loader2,
  MapPin,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import type {
  DistrictStatus,
  DistrictSummary,
  PdfExportOptions,
  ProjectDetail,
  ProjectScope,
} from '../../shared/types';
import { api } from '../api/client';
import { DistrictSvgMap } from '../components/DistrictSvgMap';
import { LocationLotteryDialog } from '../components/LocationLotteryDialog';
import { PdfExportDialog } from '../components/PdfExportDialog';
import { ResetConfirmDialog } from '../components/ResetConfirmDialog';
import { useToast } from '../components/Toast';

type FilterStatus = 'all' | DistrictStatus;

export function DistrictMapPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const numericId = Number(projectId);
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lotteryOpen, setLotteryOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [pdfDialogOpen, setPdfDialogOpen] = useState(false);
  const [scopeConfirmOpen, setScopeConfirmOpen] = useState(false);
  const [switchingScope, setSwitchingScope] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerSearch, setDrawerSearch] = useState('');
  const [drawerFilter, setDrawerFilter] = useState<FilterStatus>('all');
  const [reloading, setReloading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [updatingDistrictId, setUpdatingDistrictId] = useState<number | null>(null);
  const [lastSelectedId, setLastSelectedId] = useState<number | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ id: number; seq: number } | null>(null);

  const fetchProject = useCallback(async (silent = false) => {
    if (!Number.isInteger(numericId) || numericId <= 0) {
      setError('無効なプロジェクトIDです。');
      setLoading(false);
      return;
    }
    try {
      const data = await api.getProject(numericId);
      setProject(data);
      setError(null);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : 'プロジェクトの取得に失敗しました。');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [numericId]);

  useEffect(() => {
    void fetchProject();
  }, [fetchProject]);

  // 街区ロード中は 1.5 秒間隔でポーリング
  useEffect(() => {
    if (project?.loadStatus !== 'loading') return;
    const timer = window.setInterval(() => {
      void fetchProject(true);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [project?.loadStatus, fetchProject]);

  const handleDistrictClick = (district: DistrictSummary) => {
    navigate(`/projects/${numericId}/districts/${district.id}`);
  };

  const handleConfirmLottery = async (district: DistrictSummary) => {
    try {
      await api.updateDistrictStatus(district.id, 'selected');
      setLastSelectedId(district.id);
      setLotteryOpen(false);
      showToast(`「${district.name}」をロケ地に決定しました！`, 'success');
      await fetchProject(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新に失敗しました', 'error');
    }
  };

  // Issue #6: ロケ決定済みを取り消して未ロケに戻す
  const handleCancelSelected = async (district: DistrictSummary) => {
    if (updatingDistrictId !== null) return;
    setUpdatingDistrictId(district.id);
    try {
      await api.updateDistrictStatus(district.id, 'unvisited');
      setLastSelectedId((prev) => (prev === district.id ? null : prev));
      showToast(`「${district.name}」のロケ決定を取り消しました`, 'success');
      await fetchProject(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '決定取消に失敗しました', 'error');
    } finally {
      setUpdatingDistrictId(null);
    }
  };

  // Issue #6: 未ロケ街区を手動で「ロケ決定」状態にする
  const handleManualSelect = async (district: DistrictSummary) => {
    if (updatingDistrictId !== null) return;
    setUpdatingDistrictId(district.id);
    try {
      await api.updateDistrictStatus(district.id, 'selected');
      setLastSelectedId(district.id);
      showToast(`「${district.name}」をロケ地に決定しました`, 'success');
      await fetchProject(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'ロケ決定に失敗しました', 'error');
    } finally {
      setUpdatingDistrictId(null);
    }
  };

  const handleReset = async (deleteSpots: boolean) => {
    if (!project) return;
    try {
      const res = await api.resetProject(project.id, deleteSpots);
      setResetOpen(false);
      setLastSelectedId(null);
      if (deleteSpots) {
        showToast(
          `${res.resetDistricts}街区を未ロケに戻し、${res.deletedSpots}件の訪問地点を削除しました`,
          'success'
        );
      } else {
        showToast(`${res.resetDistricts}街区を未ロケ（灰色）に戻しました`, 'success');
      }
      await fetchProject(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'リセットに失敗しました', 'error');
    }
  };

  const handleReload = async () => {
    if (!project || reloading) return;
    setReloading(true);
    try {
      await api.reloadProject(project.id);
      showToast('街区データの再取得を開始しました', 'info');
      await fetchProject(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '再取得に失敗しました', 'error');
    } finally {
      setReloading(false);
    }
  };

  const handleExportGeoJson = async () => {
    if (!project || exporting) return;
    setExporting(true);
    try {
      await api.downloadProjectGeoJson(project.id, `${project.name}.geojson`);
      showToast(`「${project.name}」のGeoJSONを出力しました`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'GeoJSON出力に失敗しました', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleExportPdf = async (options: PdfExportOptions) => {
    if (!project) return;
    try {
      await api.downloadProjectPdf(project.id, options, `${project.name}_街区地図.pdf`);
      showToast(`「${project.name}」の印刷用PDFを出力しました`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'PDF出力に失敗しました', 'error');
      throw err;
    }
  };

  const handleFocusDistrict = (district: DistrictSummary) => {
    setDrawerOpen(false);
    setFocusTarget((prev) => ({ id: district.id, seq: (prev?.seq ?? 0) + 1 }));
  };

  // Issue #17: 街区単位 ⇔ 市区町村単位モードの切替（登録済み地物データは維持）
  const handleConfirmSwitchScope = async () => {
    if (!project || switchingScope) return;
    const nextScope: ProjectScope =
      project.scope === 'municipality' ? 'district' : 'municipality';
    setSwitchingScope(true);
    try {
      await api.updateProjectScope(project.id, nextScope);
      setScopeConfirmOpen(false);
      setLastSelectedId(null);
      setFocusTarget(null);
      showToast(
        nextScope === 'municipality'
          ? '「市区町村単位」モードに切り替えました'
          : '「街区単位」モードに切り替えました',
        'success'
      );
      await fetchProject(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'モード切替に失敗しました', 'error');
    } finally {
      setSwitchingScope(false);
    }
  };

  const filteredDistricts = useMemo(() => {
    if (!project) return [];
    const q = drawerSearch.trim().toLowerCase();
    return project.districts.filter((d) => {
      if (drawerFilter !== 'all' && d.status !== drawerFilter) return false;
      if (q && !d.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [project, drawerSearch, drawerFilter]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-slate-50 text-sm text-slate-600">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-orange-500" />
        地図データを読み込んでいます...
      </div>
    );
  }

  if (error || !project) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 bg-slate-50 p-6 text-center">
        <AlertCircle className="h-10 w-10 text-red-500" />
        <p className="text-sm font-bold text-slate-800">{error ?? 'プロジェクトが見つかりません。'}</p>
        <button
          type="button"
          onClick={() => navigate('/')}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-orange-500 px-4 text-sm font-bold text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          一覧へ戻る
        </button>
      </div>
    );
  }

  const loadPct =
    project.loadTotal > 0 ? Math.round((project.loadDone / project.loadTotal) * 100) : 0;

  return (
    <div className="flex h-full flex-col bg-slate-50">
      {/* ヘッダー */}
      <header className="z-20 shrink-0 border-b border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between gap-2 px-3 py-2.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
              aria-label="プロジェクト一覧に戻る"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="truncate text-base font-black text-slate-900 sm:text-lg">
                  {project.name}
                </h1>
                {project.scope === 'municipality' && (
                  <span className="shrink-0 rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-700">
                    市区町村単位
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2.5 text-[11px] font-semibold text-slate-500">
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  完了 {project.completedDistricts}
                </span>
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-red-500" />
                  決定 {project.selectedDistricts}
                </span>
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-slate-300" />
                  未ロケ {project.unvisitedDistricts}
                </span>
              </div>
            </div>
          </div>

          {/* 街区一覧ドロワー切替 */}
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            disabled={project.loadStatus !== 'ready'}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-40 sm:text-sm"
          >
            <List className="h-4 w-4" />
            <span className="hidden sm:inline">街区一覧</span>
          </button>
        </div>

        {/* 操作バー */}
        {project.loadStatus === 'ready' && (
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/80 px-3 py-2 sm:px-5">
            <div className="flex flex-1 items-center gap-2">
              <button
                type="button"
                onClick={() => setLotteryOpen(true)}
                className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-orange-500 to-red-500 px-4 text-sm font-extrabold text-white shadow-sm transition hover:brightness-105 active:scale-[0.98] sm:flex-none"
              >
                <Sparkles className="h-4 w-4" />
                ロケ地決定
              </button>
              <button
                type="button"
                onClick={() => setResetOpen(true)}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 transition hover:bg-slate-100 sm:px-3.5 sm:text-sm"
              >
                <RotateCcw className="h-4 w-4" />
                <span className="hidden sm:inline">ロケ地</span>リセット
              </button>
              <button
                type="button"
                onClick={handleExportGeoJson}
                disabled={exporting}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 transition hover:bg-slate-100 disabled:opacity-50 sm:px-3.5 sm:text-sm"
                title="市区町村プロジェクト一式をGeoJSONで出力"
              >
                {exporting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                <span>GeoJSON<span className="hidden sm:inline">出力</span></span>
              </button>
              <button
                type="button"
                onClick={() => setPdfDialogOpen(true)}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 transition hover:bg-slate-100 sm:px-3.5 sm:text-sm"
                title="印刷用PDFファイルを出力"
              >
                <Printer className="h-4 w-4" />
                <span>PDF<span className="hidden sm:inline">印刷</span></span>
              </button>
              <button
                type="button"
                onClick={() => setScopeConfirmOpen(true)}
                className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 text-xs font-bold text-blue-700 transition hover:bg-blue-100 sm:px-3.5 sm:text-sm"
                title="街区単位と市区町村単位を切り替え（登録済みデータは維持）"
              >
                <ArrowLeftRight className="h-4 w-4" />
                <span>
                  {project.scope === 'municipality' ? '街区単位へ' : '市区町村単位へ'}
                </span>
              </button>
            </div>

            {/* 凡例（PC向け） */}
            <div className="hidden items-center gap-3 text-xs font-semibold text-slate-600 md:flex">
              <span className="flex items-center gap-1">
                <span className="h-3 w-3 rounded border border-slate-300 bg-slate-300" />
                未ロケ
              </span>
              <span className="flex items-center gap-1">
                <span className="h-3 w-3 rounded bg-red-500" />
                決定済
              </span>
              <span className="flex items-center gap-1">
                <span className="h-3 w-3 rounded bg-emerald-500" />
                ロケ完了
              </span>
              <span className="flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5 text-orange-500" />
                訪問地点
              </span>
            </div>
          </div>
        )}
      </header>

      {/* メインエリア */}
      <main className="relative flex-1 overflow-hidden">
        {project.loadStatus === 'loading' && (
          <div className="flex h-full flex-col items-center justify-center gap-4 bg-white p-6 text-center">
            <Loader2 className="h-10 w-10 animate-spin text-orange-500" />
            <div>
              <p className="text-base font-bold text-slate-900">
                住所LODから街区ポリゴンを取得しています...
              </p>
              <p className="mt-1 text-sm text-slate-500">
                {project.loadTotal > 0
                  ? `${project.loadDone} / ${project.loadTotal} 街区 (${loadPct}%)`
                  : '街区一覧を読み込み中...'}
              </p>
            </div>
            <div className="h-3 w-full max-w-sm overflow-hidden rounded-full bg-orange-100">
              <div
                className="h-full rounded-full bg-orange-500 transition-all duration-300"
                style={{ width: `${project.loadTotal > 0 ? Math.max(5, loadPct) : 12}%` }}
              />
            </div>
            <p className="max-w-sm text-xs text-slate-400">
              初回取得のみ少し時間がかかります。一度取得した街区はSQLiteにキャッシュされます。
            </p>
          </div>
        )}

        {project.loadStatus === 'error' && (
          <div className="flex h-full flex-col items-center justify-center gap-4 bg-white p-6 text-center">
            <AlertCircle className="h-10 w-10 text-red-500" />
            <div>
              <p className="text-base font-bold text-slate-900">街区データの取得に失敗しました</p>
              <p className="mt-1 text-sm text-slate-600">{project.loadError}</p>
            </div>
            <button
              type="button"
              onClick={handleReload}
              disabled={reloading}
              className="inline-flex h-11 items-center gap-2 rounded-xl bg-orange-500 px-5 text-sm font-bold text-white shadow-sm hover:bg-orange-600 disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${reloading ? 'animate-spin' : ''}`} />
              再取得する
            </button>
          </div>
        )}

        {project.loadStatus === 'ready' && (
          <DistrictSvgMap
            districts={project.districts}
            onDistrictClick={handleDistrictClick}
            highlightedDistrictId={lastSelectedId}
            focusDistrictId={focusTarget?.id ?? null}
            focusRequestSeq={focusTarget?.seq ?? 0}
          />
        )}
      </main>

      {/* 街区一覧ドロワー（小さい街区もスマホで確実にタップ可能） */}
      {drawerOpen && (
        <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/40 backdrop-blur-[1px]">
          <button
            type="button"
            className="flex-1 cursor-default"
            onClick={() => setDrawerOpen(false)}
            aria-label="閉じる"
          />
          <aside className="flex h-full w-full max-w-sm flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3.5">
              <h2 className="text-base font-bold text-slate-900">
                街区一覧（{filteredDistricts.length} / {project.districts.length}）
              </h2>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                aria-label="閉じる"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-2.5 border-b border-slate-100 p-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={drawerSearch}
                  onChange={(e) => setDrawerSearch(e.target.value)}
                  placeholder="街区名で絞り込み"
                  className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm outline-none focus:border-orange-500 focus:bg-white"
                />
              </div>
              <div className="flex gap-1.5">
                {(
                  [
                    ['all', 'すべて'],
                    ['unvisited', '未ロケ'],
                    ['selected', '決定済'],
                    ['completed', '完了'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setDrawerFilter(key)}
                    className={`flex-1 rounded-lg py-1.5 text-xs font-bold transition ${
                      drawerFilter === key
                        ? 'bg-orange-500 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <ul className="flex-1 divide-y divide-slate-100 overflow-y-auto">
              {filteredDistricts.length === 0 ? (
                <li className="px-4 py-8 text-center text-sm text-slate-400">
                  該当する街区がありません
                </li>
              ) : (
                filteredDistricts.map((d) => {
                  const badge =
                    d.status === 'completed'
                      ? { label: '完了', cls: 'bg-emerald-100 text-emerald-800' }
                      : d.status === 'selected'
                        ? { label: '決定済', cls: 'bg-red-100 text-red-800' }
                        : { label: '未ロケ', cls: 'bg-slate-100 text-slate-600' };
                  return (
                    <li key={d.id} className="flex items-center">
                      <button
                        type="button"
                        onClick={() => handleDistrictClick(d)}
                        className="flex min-w-0 flex-1 items-center justify-between gap-2 px-4 py-3 text-left transition hover:bg-orange-50"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold text-slate-900">{d.name}</p>
                          {d.spotCount > 0 && (
                            <p className="mt-0.5 flex items-center gap-1 text-xs font-medium text-orange-600">
                              <MapPin className="h-3 w-3" />
                              訪問地点 {d.spotCount} 件
                            </p>
                          )}
                        </div>
                        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleFocusDistrict(d)}
                        className="mr-1.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
                        aria-label={`${d.name}を地図で拡大表示`}
                        title="地図上でフォーカス"
                      >
                        <Crosshair className="h-3.5 w-3.5" />
                      </button>
                      {d.status === 'unvisited' && (
                        <button
                          type="button"
                          onClick={() => handleManualSelect(d)}
                          disabled={updatingDistrictId === d.id}
                          className="mr-3 inline-flex shrink-0 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] font-bold text-red-700 transition hover:bg-red-100 disabled:opacity-50"
                          aria-label={`${d.name}をロケ地に決定する`}
                          title="この街区をロケ決定済みにする"
                        >
                          <Flag className="h-3 w-3" />
                          決定
                        </button>
                      )}
                      {d.status === 'selected' && (
                        <button
                          type="button"
                          onClick={() => handleCancelSelected(d)}
                          disabled={updatingDistrictId === d.id}
                          className="mr-3 inline-flex shrink-0 items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] font-bold text-red-700 transition hover:bg-red-100 disabled:opacity-50"
                          aria-label={`${d.name}のロケ決定を取り消す`}
                          title="決定を取り消して未ロケに戻す"
                        >
                          <Undo2 className="h-3 w-3" />
                          取消
                        </button>
                      )}
                    </li>
                  );
                })
              )}
            </ul>
          </aside>
        </div>
      )}

      {/* ロケ地決定ダイアログ */}
      <LocationLotteryDialog
        open={lotteryOpen}
        districts={project.districts}
        onClose={() => setLotteryOpen(false)}
        onConfirm={handleConfirmLottery}
        onCancelSelected={handleCancelSelected}
      />

      {/* ロケ地リセット確認ダイアログ */}
      <ResetConfirmDialog
        open={resetOpen}
        projectName={project.name}
        spotCount={project.spotCount}
        onClose={() => setResetOpen(false)}
        onConfirm={handleReset}
      />

      {/* 印刷用 PDF 出力ダイアログ */}
      <PdfExportDialog
        open={pdfDialogOpen}
        projectName={project.name}
        districtCount={project.districts.length}
        onClose={() => setPdfDialogOpen(false)}
        onExport={handleExportPdf}
      />

      {/* モード切替確認ダイアログ（Issue #17） */}
      {scopeConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl">
            <div className="flex items-center gap-2 text-blue-700">
              <ArrowLeftRight className="h-5 w-5" />
              <h2 className="text-base font-bold text-slate-900">
                「{project.scope === 'municipality' ? '街区単位' : '市区町村単位'}」モードへ切替
              </h2>
            </div>
            <p className="mt-2.5 text-sm leading-relaxed text-slate-600">
              <strong>{project.name}</strong> を
              <strong>
                {project.scope === 'municipality' ? '街区単位（町名ごと）' : '市区町村単位（1エリア）'}
              </strong>
              モードに切り替えますか？
            </p>
            <p className="mt-2 rounded-xl border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-blue-900">
              登録済みの訪問地点・写真や各モードのロケ状態はそのまま維持されます。
              {project.scope === 'municipality'
                ? ' 市区町村モードで追加した訪問地点も、座標から該当街区へ自動で紐づけられます。'
                : ' 街区モードで登録した訪問地点も、すべて市区町村モードに統合表示されます。'}
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setScopeConfirmOpen(false)}
                disabled={switchingScope}
                className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleConfirmSwitchScope}
                disabled={switchingScope}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white shadow-sm hover:bg-blue-700 disabled:opacity-60"
              >
                {switchingScope ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    切替中...
                  </>
                ) : (
                  '切り替える'
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
