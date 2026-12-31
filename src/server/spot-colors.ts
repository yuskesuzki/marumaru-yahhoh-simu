import type { DatabaseSync } from 'node:sqlite';
import type { SpotColor } from '../shared/types.js';

export const DEFAULT_SPOT_COLORS: ReadonlyArray<{ color: string; label: string }> = [
  { color: '#ef4444', label: '' }, // 赤
  { color: '#3b82f6', label: '' }, // 青
  { color: '#22c55e', label: '' }, // 緑
  { color: '#eab308', label: '' }, // 黄
  { color: '#a855f7', label: '' }, // 紫
];

export const MAX_SPOT_COLORS = 20;
export const MAX_SPOT_COLOR_LABEL_LENGTH = 30;

interface SpotColorRow {
  id: number;
  project_id: number;
  color: string;
  label: string;
  sort_order: number;
}

function mapSpotColor(row: SpotColorRow): SpotColor {
  return {
    id: row.id,
    projectId: row.project_id,
    color: row.color,
    label: row.label ?? '',
    sortOrder: Number(row.sort_order ?? 0),
  };
}

export function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(trimmed)) return null;
  return trimmed.toLowerCase();
}

export function ensureProjectSpotColors(db: DatabaseSync, projectId: number): SpotColor[] {
  const existing = db
    .prepare(
      `SELECT id, project_id, color, label, sort_order
       FROM project_spot_colors
       WHERE project_id = ?
       ORDER BY sort_order ASC, id ASC`
    )
    .all(projectId) as unknown as SpotColorRow[];

  if (existing.length > 0) {
    return existing.map(mapSpotColor);
  }

  db.exec('BEGIN');
  try {
    const insert = db.prepare(
      `INSERT INTO project_spot_colors (project_id, color, label, sort_order)
       VALUES (?, ?, ?, ?)`
    );
    DEFAULT_SPOT_COLORS.forEach((entry, idx) => {
      insert.run(projectId, entry.color, entry.label, idx);
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const created = db
    .prepare(
      `SELECT id, project_id, color, label, sort_order
       FROM project_spot_colors
       WHERE project_id = ?
       ORDER BY sort_order ASC, id ASC`
    )
    .all(projectId) as unknown as SpotColorRow[];

  return created.map(mapSpotColor);
}

interface NormalizedColorInput {
  id: number | null;
  color: string;
  label: string;
}

export function replaceProjectSpotColors(
  db: DatabaseSync,
  projectId: number,
  rawColors: unknown
): { ok: true; colors: SpotColor[] } | { ok: false; error: string } {
  if (!Array.isArray(rawColors)) {
    return { ok: false, error: 'colors は配列で指定してください。' };
  }
  if (rawColors.length < 1) {
    return { ok: false, error: 'ピンの色は最低1色以上必要です。' };
  }
  if (rawColors.length > MAX_SPOT_COLORS) {
    return { ok: false, error: `ピンの色は最大${MAX_SPOT_COLORS}色まで設定できます。` };
  }

  const existingRows = db
    .prepare('SELECT id FROM project_spot_colors WHERE project_id = ?')
    .all(projectId) as unknown as Array<{ id: number }>;
  const existingIds = new Set(existingRows.map((r) => r.id));
  const seenIds = new Set<number>();

  const normalized: NormalizedColorInput[] = [];
  for (const item of rawColors) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: '各色のデータ形式が不正です。' };
    }
    const obj = item as { id?: unknown; color?: unknown; label?: unknown };
    const color = normalizeHexColor(obj.color);
    if (!color) {
      return { ok: false, error: '色は #rrggbb 形式で指定してください。' };
    }
    let label = '';
    if (obj.label !== undefined && obj.label !== null) {
      if (typeof obj.label !== 'string') {
        return { ok: false, error: 'ラベルは文字列で指定してください。' };
      }
      label = obj.label.trim();
      if (Array.from(label).length > MAX_SPOT_COLOR_LABEL_LENGTH) {
        return {
          ok: false,
          error: `ラベルは${MAX_SPOT_COLOR_LABEL_LENGTH}文字以内で入力してください。`,
        };
      }
    }

    let id: number | null = null;
    if (obj.id !== undefined && obj.id !== null) {
      const parsedId = Number(obj.id);
      if (!Number.isInteger(parsedId) || parsedId <= 0) {
        return { ok: false, error: '無効な色IDが含まれています。' };
      }
      if (!existingIds.has(parsedId)) {
        return { ok: false, error: 'このプロジェクトに属さない色IDが含まれています。' };
      }
      if (seenIds.has(parsedId)) {
        return { ok: false, error: '重複した色IDが含まれています。' };
      }
      seenIds.add(parsedId);
      id = parsedId;
    }

    normalized.push({ id, color, label });
  }

  db.exec('BEGIN');
  try {
    const deleteStmt = db.prepare(
      'DELETE FROM project_spot_colors WHERE project_id = ? AND id = ?'
    );
    for (const oldId of existingIds) {
      if (!seenIds.has(oldId)) {
        deleteStmt.run(projectId, oldId);
      }
    }

    const updateStmt = db.prepare(
      `UPDATE project_spot_colors
       SET color = ?, label = ?, sort_order = ?, updated_at = datetime('now')
       WHERE id = ? AND project_id = ?`
    );
    const insertStmt = db.prepare(
      `INSERT INTO project_spot_colors (project_id, color, label, sort_order)
       VALUES (?, ?, ?, ?)`
    );

    normalized.forEach((entry, idx) => {
      if (entry.id !== null) {
        updateStmt.run(entry.color, entry.label, idx, entry.id, projectId);
      } else {
        insertStmt.run(projectId, entry.color, entry.label, idx);
      }
    });

    db.prepare(`UPDATE projects SET updated_at = datetime('now') WHERE id = ?`).run(projectId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { ok: true, colors: ensureProjectSpotColors(db, projectId) };
}

export function resolveValidColorId(
  db: DatabaseSync,
  projectId: number,
  raw: unknown
): { ok: true; colorId: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, colorId: null };
  if (typeof raw !== 'string') {
    return { ok: false, error: '指定されたピンの色が見つかりません。' };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, colorId: null };
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return { ok: false, error: '指定されたピンの色が見つかりません。' };
  }
  const row = db
    .prepare('SELECT id FROM project_spot_colors WHERE id = ? AND project_id = ?')
    .get(parsed, projectId) as { id: number } | undefined;
  if (!row) {
    return { ok: false, error: '指定されたピンの色が見つかりません。' };
  }
  return { ok: true, colorId: row.id };
}
