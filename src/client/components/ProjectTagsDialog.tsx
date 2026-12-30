import { useEffect, useMemo, useState } from 'react';
import { Loader2, Plus, Tag, X } from 'lucide-react';
import type { ProjectSummary } from '../../shared/types';

export const MAX_TAGS_PER_PROJECT = 20;
export const MAX_TAG_LENGTH = 30;

interface Props {
  project: ProjectSummary | null;
  allTags: string[];
  onClose: () => void;
  onSave: (projectId: number, tags: string[]) => Promise<void>;
}

export function ProjectTagsDialog({ project, allTags, onClose, onSave }: Props) {
  const [tags, setTags] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (project) {
      setTags(project.tags);
      setInput('');
      setError(null);
      setSaving(false);
    }
  }, [project]);

  const suggestions = useMemo(() => {
    const selectedSet = new Set(tags);
    return allTags.filter((tag) => !selectedSet.has(tag));
  }, [allTags, tags]);

  if (!project) return null;

  const tryAddTag = (raw: string, baseTags: string[]): { ok: true; next: string[] } | { ok: false; message: string } => {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, next: baseTags };
    if (Array.from(trimmed).length > MAX_TAG_LENGTH) {
      return { ok: false, message: `タグは1つあたり${MAX_TAG_LENGTH}文字以内で入力してください。` };
    }
    if (baseTags.includes(trimmed)) {
      return { ok: true, next: baseTags };
    }
    if (baseTags.length >= MAX_TAGS_PER_PROJECT) {
      return { ok: false, message: `タグは1プロジェクトあたり最大${MAX_TAGS_PER_PROJECT}個まで設定できます。` };
    }
    return { ok: true, next: [...baseTags, trimmed] };
  };

  const handleAdd = (raw: string) => {
    const result = tryAddTag(raw, tags);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setTags(result.next);
    setInput('');
    setError(null);
  };

  const handleRemove = (target: string) => {
    setTags((prev) => prev.filter((t) => t !== target));
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const pending = tryAddTag(input, tags);
    if (!pending.ok) {
      setError(pending.message);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onSave(project.id, pending.next);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'タグの保存に失敗しました。');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-tags-dialog-title"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 text-violet-700">
            <Tag className="h-5 w-5 shrink-0" />
            <h3 id="project-tags-dialog-title" className="text-base font-bold text-slate-900">
              タグを編集
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 disabled:opacity-50"
            aria-label="閉じる"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <p className="mt-1.5 text-xs font-semibold text-slate-500">
          {project.name}（{tags.length} / {MAX_TAGS_PER_PROJECT}）
        </p>

        {/* 設定中タグ */}
        <div className="mt-3 min-h-[2.75rem] rounded-xl border border-slate-200 bg-slate-50 p-2">
          {tags.length === 0 ? (
            <p className="px-1 py-1 text-xs text-slate-400">まだタグが設定されていません</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-2.5 py-0.5 text-xs font-bold text-violet-700"
                >
                  <span>#{tag}</span>
                  <button
                    type="button"
                    onClick={() => handleRemove(tag)}
                    disabled={saving}
                    className="rounded-full p-0.5 text-violet-500 hover:bg-violet-200/70 hover:text-violet-900"
                    aria-label={`タグ「${tag}」を削除`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* タグ追加入力 */}
        <div className="mt-3 flex gap-2">
          <input
            type="text"
            value={input}
            disabled={saving}
            onChange={(e) => {
              setInput(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleAdd(input);
              }
            }}
            placeholder="新しいタグを入力（例: 東葛, 日帰り）"
            aria-label="新しいタグを入力"
            className="h-10 flex-1 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-500/20 disabled:opacity-60"
          />
          <button
            type="button"
            onClick={() => handleAdd(input)}
            disabled={saving || !input.trim()}
            className="inline-flex h-10 shrink-0 items-center gap-1 rounded-xl border border-violet-200 bg-violet-50 px-3 text-xs font-bold text-violet-700 transition hover:bg-violet-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" />
            追加
          </button>
        </div>

        {/* 既存タグ候補 */}
        {suggestions.length > 0 && (
          <div className="mt-3">
            <p className="mb-1.5 text-[11px] font-bold text-slate-500">既存のタグから追加:</p>
            <div className="flex flex-wrap gap-1.5">
              {suggestions.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => handleAdd(tag)}
                  disabled={saving}
                  className="inline-flex items-center gap-0.5 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 transition hover:border-violet-300 hover:bg-violet-50 hover:text-violet-700 disabled:opacity-50"
                >
                  <Plus className="h-3 w-3" />
                  {tag}
                </button>
              ))}
            </div>
          </div>
        )}

        {error && (
          <p className="mt-2.5 rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-700">
            {error}
          </p>
        )}

        <div className="mt-5 flex items-center justify-end gap-2">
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
            className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-violet-600 px-4 text-sm font-bold text-white shadow-sm hover:bg-violet-700 disabled:opacity-60"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {saving ? '保存中...' : '保存'}
          </button>
        </div>
      </form>
    </div>
  );
}
