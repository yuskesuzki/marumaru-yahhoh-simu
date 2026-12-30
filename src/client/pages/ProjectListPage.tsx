import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ChevronRight,
  Compass,
  Download,
  Filter,
  Loader2,
  MapPin,
  Plus,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { MunicipalityMaster, ProjectScope, ProjectSummary } from '../../shared/types';
import { api } from '../api/client';
import { MunicipalityAutocomplete } from '../components/MunicipalityAutocomplete';
import {
  MAX_TAG_LENGTH,
  MAX_TAGS_PER_PROJECT,
  ProjectTagsDialog,
} from '../components/ProjectTagsDialog';
import { useToast } from '../components/Toast';

const PREFECTURE_ORDER = [
  '北海道',
  '青森県',
  '岩手県',
  '宮城県',
  '秋田県',
  '山形県',
  '福島県',
  '茨城県',
  '栃木県',
  '群馬県',
  '埼玉県',
  '千葉県',
  '東京都',
  '神奈川県',
  '新潟県',
  '富山県',
  '石川県',
  '福井県',
  '山梨県',
  '長野県',
  '岐阜県',
  '静岡県',
  '愛知県',
  '三重県',
  '滋賀県',
  '京都府',
  '大阪府',
  '兵庫県',
  '奈良県',
  '和歌山県',
  '鳥取県',
  '島根県',
  '岡山県',
  '広島県',
  '山口県',
  '徳島県',
  '香川県',
  '愛媛県',
  '高知県',
  '福岡県',
  '佐賀県',
  '長崎県',
  '熊本県',
  '大分県',
  '宮崎県',
  '鹿児島県',
  '沖縄県',
];

const PREFECTURE_INDEX = new Map(PREFECTURE_ORDER.map((name, idx) => [name, idx]));

function tryAppendTag(
  raw: string,
  current: string[]
): { ok: true; next: string[] } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, next: current };
  if (Array.from(trimmed).length > MAX_TAG_LENGTH) {
    return { ok: false, message: `タグは1つあたり${MAX_TAG_LENGTH}文字以内で入力してください。` };
  }
  if (current.includes(trimmed)) return { ok: true, next: current };
  if (current.length >= MAX_TAGS_PER_PROJECT) {
    return { ok: false, message: `タグは1プロジェクトあたり最大${MAX_TAGS_PER_PROJECT}個まで設定できます。` };
  }
  return { ok: true, next: [...current, trimmed] };
}

export function ProjectListPage() {
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [selectedMuni, setSelectedMuni] = useState<MunicipalityMaster | null>(null);
  const [scope, setScope] = useState<ProjectScope>('district');
  const [createTags, setCreateTags] = useState<string[]>([]);
  const [createTagInput, setCreateTagInput] = useState('');
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [exportingId, setExportingId] = useState<number | null>(null);
  const [editingTagsProject, setEditingTagsProject] = useState<ProjectSummary | null>(null);

  // Issue #20 / #21: 都道府県・タグによる絞り込み
  const [selectedPrefecture, setSelectedPrefecture] = useState<string>('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);

  const loadProjects = useCallback(async (silent = false) => {
    try {
      const items = await api.listProjects();
      setProjects(items);
    } catch (err) {
      if (!silent) {
        showToast(err instanceof Error ? err.message : '一覧の取得に失敗しました', 'error');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  // 街区データ取得中のプロジェクトがある間は進捗をポーリング
  useEffect(() => {
    const hasLoading = projects.some((p) => p.loadStatus === 'loading');
    if (!hasLoading) return;
    const timer = window.setInterval(() => {
      void loadProjects(true);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [projects, loadProjects]);

  const prefectureOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of projects) {
      counts.set(p.prefecture, (counts.get(p.prefecture) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort(([a], [b]) => {
        const ia = PREFECTURE_INDEX.get(a) ?? 999;
        const ib = PREFECTURE_INDEX.get(b) ?? 999;
        if (ia !== ib) return ia - ib;
        return a.localeCompare(b, 'ja');
      })
      .map(([name, count]) => ({ name, count }));
  }, [projects]);

  const tagOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of projects) {
      for (const t of p.tags) {
        counts.set(t, (counts.get(t) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b, 'ja'))
      .map(([tag, count]) => ({ tag, count }));
  }, [projects]);

  const allTags = useMemo(() => tagOptions.map((o) => o.tag), [tagOptions]);

  const createTagSuggestions = useMemo(() => {
    const currentSet = new Set(createTags);
    return allTags.filter((t) => !currentSet.has(t));
  }, [allTags, createTags]);

  // 削除やタグ編集で選択中の都道府県・タグが存在しなくなったら自動解除
  useEffect(() => {
    if (selectedPrefecture && !prefectureOptions.some((o) => o.name === selectedPrefecture)) {
      setSelectedPrefecture('');
    }
  }, [selectedPrefecture, prefectureOptions]);

  useEffect(() => {
    if (selectedTags.length === 0) return;
    const valid = new Set(allTags);
    const next = selectedTags.filter((t) => valid.has(t));
    if (next.length !== selectedTags.length) {
      setSelectedTags(next);
    }
  }, [selectedTags, allTags]);

  const filteredProjects = useMemo(() => {
    return projects.filter((p) => {
      if (selectedPrefecture && p.prefecture !== selectedPrefecture) return false;
      if (selectedTags.length > 0 && !selectedTags.every((tag) => p.tags.includes(tag))) {
        return false;
      }
      return true;
    });
  }, [projects, selectedPrefecture, selectedTags]);

  const hasActiveFilter = selectedPrefecture !== '' || selectedTags.length > 0;

  const handleToggleFilterTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]
    );
  };

  const handleClearFilters = () => {
    setSelectedPrefecture('');
    setSelectedTags([]);
  };

  const handleAddCreateTag = (raw: string) => {
    const res = tryAppendTag(raw, createTags);
    if (!res.ok) {
      showToast(res.message, 'info');
      return;
    }
    setCreateTags(res.next);
    setCreateTagInput('');
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMuni || creating) {
      if (!selectedMuni) {
        showToast('候補一覧から都道府県・市区町村を選択してください。', 'info');
      }
      return;
    }

    const pendingTags = tryAppendTag(createTagInput, createTags);
    if (!pendingTags.ok) {
      showToast(pendingTags.message, 'info');
      return;
    }

    setCreating(true);
    try {
      const result = await api.createProject(selectedMuni.loaUri, scope, pendingTags.next);
      if (result.ok) {
        setProjects((prev) => [result.project, ...prev]);
        setSelectedMuni(null);
        setCreateTags([]);
        setCreateTagInput('');
        showToast(`「${result.project.name}」のプロジェクトを作成しました`, 'success');
      } else {
        showToast(result.message, 'info');
        if (result.existingProjectId > 0) {
          navigate(`/projects/${result.existingProjectId}`);
        }
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'プロジェクト作成に失敗しました', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleSaveProjectTags = async (projectId: number, tags: string[]) => {
    const res = await api.updateProjectTags(projectId, tags);
    setProjects((prev) => prev.map((p) => (p.id === projectId ? res.project : p)));
    showToast(`「${res.project.name}」のタグを更新しました`, 'success');
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await api.deleteProject(deleteTarget.id);
      setProjects((prev) => prev.filter((p) => p.id !== deleteTarget.id));
      showToast(`「${deleteTarget.name}」を削除しました`, 'success');
      setDeleteTarget(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '削除に失敗しました', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handleExportProject = async (project: ProjectSummary) => {
    if (exportingId !== null) return;
    setExportingId(project.id);
    try {
      await api.downloadProjectGeoJson(project.id, `${project.name}.geojson`);
      showToast(`「${project.name}」のGeoJSONを出力しました`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'GeoJSON出力に失敗しました', 'error');
    } finally {
      setExportingId(null);
    }
  };

  return (
    <div className="min-h-full bg-gradient-to-b from-orange-50 via-amber-50/30 to-slate-50">
      {/* ヘッダー */}
      <header className="border-b border-orange-200/70 bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-sm">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-4 py-5 sm:px-6">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-white/20 backdrop-blur">
            <Compass className="h-6 w-6 text-white" />
          </div>
          <div>
            <h1 className="text-xl font-black tracking-wide sm:text-2xl">
              ◯◯ヤッホー！
            </h1>
            <p className="text-xs font-medium text-orange-50 sm:text-sm">
              全国の市区町村で街区ロケ地を決めて、街歩き記録を残そう
            </p>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
        {/* プロジェクト作成フォーム */}
        <section className="rounded-2xl border border-orange-100 bg-white p-4 shadow-sm sm:p-6">
          <h2 className="mb-3 text-base font-extrabold text-slate-900">
            新しい市区町村プロジェクトを作成
          </h2>
          <form onSubmit={handleCreate} className="space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <MunicipalityAutocomplete
                selected={selectedMuni}
                onSelect={setSelectedMuni}
                disabled={creating}
              />
              <button
                type="submit"
                disabled={!selectedMuni || creating}
                className="inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-xl bg-orange-500 px-5 text-sm font-extrabold text-white shadow-sm transition hover:bg-orange-600 active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                {creating ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
                プロジェクト作成
              </button>
            </div>

            {/* Issue #13: プロジェクトの単位選択 */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <span className="text-xs font-bold text-slate-600">作成単位:</span>
              <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
                <button
                  type="button"
                  onClick={() => setScope('district')}
                  disabled={creating}
                  className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                    scope === 'district'
                      ? 'bg-orange-500 text-white shadow-sm'
                      : 'text-slate-600 hover:bg-white'
                  }`}
                >
                  街区単位（町名ごと）
                </button>
                <button
                  type="button"
                  onClick={() => setScope('municipality')}
                  disabled={creating}
                  className={`rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                    scope === 'municipality'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-600 hover:bg-white'
                  }`}
                >
                  市区町村単位（1エリア）
                </button>
              </div>
              <span className="text-[11px] text-slate-500">
                {scope === 'district'
                  ? '町名ごとの街区ポリゴンに分割してロケ地を決定します。'
                  : '市区町村全体1ポリゴンで作成し、街歩き地図で街区境界・町名を表示します。'}
              </span>
            </div>

            {/* Issue #21: 作成時のタグ設定（任意） */}
            <div className="space-y-2">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <span className="shrink-0 text-xs font-bold text-slate-600">タグ（任意）:</span>
                <div className="flex flex-1 items-center gap-2">
                  <div className="relative flex-1 sm:max-w-xs">
                    <Tag className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={createTagInput}
                      disabled={creating}
                      onChange={(e) => setCreateTagInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          handleAddCreateTag(createTagInput);
                        }
                      }}
                      placeholder="例: 東葛, 日帰り"
                      aria-label="プロジェクトに付けるタグを入力"
                      className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs text-slate-900 outline-none focus:border-violet-500 focus:bg-white focus:ring-2 focus:ring-violet-500/20 disabled:opacity-60"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => handleAddCreateTag(createTagInput)}
                    disabled={creating || !createTagInput.trim()}
                    className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl border border-violet-200 bg-violet-50 px-3 text-xs font-bold text-violet-700 transition hover:bg-violet-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    追加
                  </button>
                </div>
              </div>

              {(createTags.length > 0 || createTagSuggestions.length > 0) && (
                <div className="flex flex-wrap items-center gap-1.5 sm:pl-[78px]">
                  {createTags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-2.5 py-0.5 text-[11px] font-bold text-violet-700"
                    >
                      <span>#{tag}</span>
                      <button
                        type="button"
                        onClick={() => setCreateTags((prev) => prev.filter((t) => t !== tag))}
                        disabled={creating}
                        className="rounded-full p-0.5 text-violet-500 hover:bg-violet-200/70 hover:text-violet-900"
                        aria-label={`タグ「${tag}」を外す`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                  {createTagSuggestions.map((tag) => (
                    <button
                      key={`suggest-${tag}`}
                      type="button"
                      onClick={() => handleAddCreateTag(tag)}
                      disabled={creating}
                      className="inline-flex items-center gap-0.5 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 transition hover:border-violet-300 hover:bg-violet-50 hover:text-violet-700 disabled:opacity-50"
                    >
                      <Plus className="h-3 w-3" />
                      {tag}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </form>
          <p className="mt-2.5 text-xs text-slate-500">
            ※ 政令指定都市は「区」単位で選択できます（例: 千葉県千葉市中央区、北海道札幌市中央区）
          </p>
        </section>

        {/* 作成済みプロジェクト一覧 */}
        <section>
          <div className="mb-3 flex items-center justify-between px-1">
            <h2 className="text-base font-extrabold text-slate-900">
              作成したプロジェクト一覧
            </h2>
            <span className="rounded-full bg-slate-200/80 px-2.5 py-0.5 text-xs font-bold text-slate-700">
              {hasActiveFilter
                ? `${filteredProjects.length} / ${projects.length} 件`
                : `${projects.length} 件`}
            </span>
          </div>

          {/* Issue #20 / #21: 都道府県・タグフィルターバー */}
          {!loading && projects.length > 0 && (
            <div className="mb-3 space-y-2.5 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-slate-600">
                    <Filter className="h-3.5 w-3.5 text-slate-500" />
                    都道府県:
                  </span>
                  <select
                    value={selectedPrefecture}
                    onChange={(e) => setSelectedPrefecture(e.target.value)}
                    aria-label="都道府県で絞り込み"
                    className="h-9 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-bold text-slate-800 outline-none transition focus:border-orange-500 focus:bg-white focus:ring-2 focus:ring-orange-500/20"
                  >
                    <option value="">すべての都道府県 ({projects.length})</option>
                    {prefectureOptions.map((opt) => (
                      <option key={opt.name} value={opt.name}>
                        {opt.name} ({opt.count})
                      </option>
                    ))}
                  </select>
                </div>

                {hasActiveFilter && (
                  <button
                    type="button"
                    onClick={handleClearFilters}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-bold text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
                  >
                    <X className="h-3.5 w-3.5" />
                    フィルターを解除
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5">
                <span className="mr-0.5 inline-flex items-center gap-1 text-xs font-bold text-slate-600">
                  <Tag className="h-3.5 w-3.5 text-violet-500" />
                  タグ:
                </span>
                {tagOptions.length === 0 ? (
                  <span className="text-[11px] text-slate-400">
                    まだタグがありません（各カードのタグボタンまたは新規作成から設定できます）
                  </span>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setSelectedTags([])}
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold transition ${
                        selectedTags.length === 0
                          ? 'bg-violet-600 text-white shadow-sm'
                          : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      すべて
                    </button>
                    {tagOptions.map(({ tag, count }) => {
                      const active = selectedTags.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => handleToggleFilterTag(tag)}
                          aria-pressed={active}
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold transition ${
                            active
                              ? 'bg-violet-600 text-white shadow-sm'
                              : 'border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100'
                          }`}
                        >
                          <span>#{tag}</span>
                          <span
                            className={`rounded-full px-1 text-[10px] ${
                              active ? 'bg-white/25 text-white' : 'bg-white/80 text-violet-600'
                            }`}
                          >
                            {count}
                          </span>
                        </button>
                      );
                    })}
                  </>
                )}
              </div>
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center rounded-2xl border border-slate-200 bg-white py-14 text-sm text-slate-500">
              <Loader2 className="mr-2 h-5 w-5 animate-spin text-orange-500" />
              読み込み中...
            </div>
          ) : projects.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center">
              <MapPin className="mb-3 h-10 w-10 text-orange-300" />
              <p className="text-base font-bold text-slate-700">
                まだプロジェクトがありません
              </p>
              <p className="mt-1 text-sm text-slate-500">
                上の入力欄から市区町村を選んで「プロジェクト作成」を押してください。
              </p>
            </div>
          ) : filteredProjects.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
              <Filter className="mb-2.5 h-8 w-8 text-slate-300" />
              <p className="text-sm font-bold text-slate-700">
                条件に一致するプロジェクトがありません
              </p>
              <button
                type="button"
                onClick={handleClearFilters}
                className="mt-3 inline-flex h-9 items-center gap-1 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-bold text-slate-700 transition hover:bg-slate-50"
              >
                <X className="h-3.5 w-3.5" />
                フィルターを解除
              </button>
            </div>
          ) : (
            <ul className="space-y-3">
              {filteredProjects.map((project) => {
                const progressPct =
                  project.totalDistricts > 0
                    ? Math.round((project.completedDistricts / project.totalDistricts) * 100)
                    : 0;
                const loadPct =
                  project.loadTotal > 0
                    ? Math.round((project.loadDone / project.loadTotal) * 100)
                    : 0;

                return (
                  <li
                    key={project.id}
                    className="group flex items-stretch overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:border-orange-300 hover:shadow-md"
                  >
                    <button
                      type="button"
                      onClick={() => navigate(`/projects/${project.id}`)}
                      className="flex flex-1 flex-col gap-2.5 p-4 text-left sm:p-5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-md bg-orange-100 px-2 py-0.5 text-[11px] font-bold text-orange-800">
                            {project.prefecture}
                          </span>
                          <span className="text-lg font-black text-slate-900">
                            {project.municipality}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              project.scope === 'municipality'
                                ? 'border border-blue-200 bg-blue-50 text-blue-700'
                                : 'border border-slate-200 bg-slate-100 text-slate-600'
                            }`}
                          >
                            {project.scope === 'municipality' ? '市区町村単位' : '街区単位'}
                          </span>
                          {project.tags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[10px] font-bold text-violet-700"
                            >
                              #{tag}
                            </span>
                          ))}
                        </div>
                        <ChevronRight className="h-5 w-5 text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-orange-500" />
                      </div>

                      {project.loadStatus === 'loading' && (
                        <div className="space-y-1">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-orange-700">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>
                              街区データを取得中...
                              {project.loadTotal > 0
                                ? ` (${project.loadDone} / ${project.loadTotal})`
                                : ''}
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-orange-100">
                            <div
                              className="h-full rounded-full bg-orange-500 transition-all duration-300"
                              style={{ width: `${project.loadTotal > 0 ? loadPct : 15}%` }}
                            />
                          </div>
                        </div>
                      )}

                      {project.loadStatus === 'error' && (
                        <div className="flex items-center gap-1.5 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700">
                          <AlertCircle className="h-4 w-4 shrink-0" />
                          <span>街区データの取得に失敗しました（開いて再取得できます）</span>
                        </div>
                      )}

                      {project.loadStatus === 'ready' && (
                        <>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold text-slate-600">
                            <span className="flex items-center gap-1">
                              <span className="h-2 w-2 rounded-full bg-emerald-500" />
                              完了 {project.completedDistricts}
                            </span>
                            <span className="flex items-center gap-1">
                              <span className="h-2 w-2 rounded-full bg-red-500" />
                              決定中 {project.selectedDistricts}
                            </span>
                            <span className="flex items-center gap-1">
                              <span className="h-2 w-2 rounded-full bg-slate-300" />
                              未ロケ {project.unvisitedDistricts}
                            </span>
                            <span className="text-slate-400">全 {project.totalDistricts} 街区</span>
                            {project.spotCount > 0 && (
                              <span className="inline-flex items-center gap-0.5 text-orange-600">
                                <MapPin className="h-3.5 w-3.5" />
                                {project.spotCount} 地点
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                              <div
                                className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                                style={{ width: `${progressPct}%` }}
                              />
                            </div>
                            <span className="w-10 text-right text-xs font-bold text-slate-500">
                              {progressPct}%
                            </span>
                          </div>
                        </>
                      )}
                    </button>

                    {project.loadStatus === 'ready' && (
                      <button
                        type="button"
                        onClick={() => handleExportProject(project)}
                        disabled={exportingId === project.id}
                        className="flex w-12 shrink-0 items-center justify-center border-l border-slate-100 text-slate-400 transition hover:bg-orange-50 hover:text-orange-600 disabled:opacity-50"
                        aria-label={`${project.name} をGeoJSONで出力`}
                        title="GeoJSONエクスポート"
                      >
                        {exportingId === project.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Download className="h-4 w-4" />
                        )}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setEditingTagsProject(project)}
                      className="flex w-12 shrink-0 items-center justify-center border-l border-slate-100 text-slate-400 transition hover:bg-violet-50 hover:text-violet-600"
                      aria-label={`${project.name} のタグを編集`}
                      title="タグを編集"
                    >
                      <Tag className="h-4 w-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => setDeleteTarget(project)}
                      className="flex w-12 shrink-0 items-center justify-center border-l border-slate-100 text-slate-400 transition hover:bg-red-50 hover:text-red-600"
                      aria-label={`${project.name} を削除`}
                      title="プロジェクトを削除"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </main>

      {/* プロジェクトタグ編集ダイアログ（Issue #21） */}
      <ProjectTagsDialog
        project={editingTagsProject}
        allTags={allTags}
        onClose={() => setEditingTagsProject(null)}
        onSave={handleSaveProjectTags}
      />

      {/* プロジェクト削除確認ダイアログ */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl">
            <h3 className="text-base font-bold text-slate-900">プロジェクトを削除しますか？</h3>
            <p className="mt-2 text-sm text-slate-600">
              <strong>{deleteTarget.name}</strong> と、それに紐づく訪問地点・写真がすべて削除されます。この操作は元に戻せません。
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
                className="h-10 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={handleDeleteConfirm}
                disabled={deleting}
                className="h-10 rounded-xl bg-red-600 px-4 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-60"
              >
                {deleting ? '削除中...' : '削除する'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
