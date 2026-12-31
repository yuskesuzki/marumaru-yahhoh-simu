import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import type { DistrictStatus, ProjectScope, SpotItem, SpotPhoto } from '../../shared/types.js';
import { removePhotoFiles } from './projects.js';
import { resolveValidColorId } from '../spot-colors.js';

function isSpotDistrictCompleted(
  db: DatabaseSync,
  spot: { project_id: number; district_status: DistrictStatus; project_scope: ProjectScope }
): boolean {
  if (spot.project_scope === 'municipality') {
    const muniDistrict = db
      .prepare("SELECT status FROM districts WHERE project_id = ? AND scope = 'municipality' LIMIT 1")
      .get(spot.project_id) as { status: DistrictStatus } | undefined;
    return muniDistrict?.status === 'completed';
  }
  return spot.district_status === 'completed';
}

const MAX_PHOTO_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_PHOTOS_PER_REQUEST = 10;

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'image/heif': '.heif',
};

function isValidLatLng(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

function validateOptionalUrl(raw: string): { valid: true; value: string } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, value: '' };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, error: 'URLは http:// または https:// で始まる形式で入力してください。' };
    }
    return { valid: true, value: trimmed };
  } catch {
    return { valid: false, error: '有効なURL（例: https://example.com）を入力してください。' };
  }
}

function getSpotWithPhotos(db: DatabaseSync, spotId: number): SpotItem | null {
  const row = db
    .prepare(
      `SELECT s.id, s.district_id, s.project_id, s.name, s.address, s.phone, s.url, s.comment, s.lat, s.lng,
              s.color_id, c.color AS pin_color, c.label AS pin_color_label,
              s.created_at, s.updated_at
       FROM spots s
       LEFT JOIN project_spot_colors c ON c.id = s.color_id
       WHERE s.id = ?`
    )
    .get(spotId) as
    | {
        id: number;
        district_id: number;
        project_id: number;
        name: string;
        address: string;
        phone: string;
        url: string;
        comment: string;
        lat: number;
        lng: number;
        color_id: number | null;
        pin_color: string | null;
        pin_color_label: string | null;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!row) return null;

  const photoRows = db
    .prepare(
      `SELECT id, spot_id, filename, original_name, mime_type, created_at
       FROM spot_photos WHERE spot_id = ? ORDER BY id ASC`
    )
    .all(spotId) as unknown as Array<{
    id: number;
    spot_id: number;
    filename: string;
    original_name: string;
    mime_type: string;
    created_at: string;
  }>;

  const photos: SpotPhoto[] = photoRows.map((p) => ({
    id: p.id,
    spotId: p.spot_id,
    filename: p.filename,
    url: `/uploads/${encodeURIComponent(p.filename)}`,
    originalName: p.original_name,
    mimeType: p.mime_type,
    createdAt: p.created_at,
  }));

  return {
    id: row.id,
    districtId: row.district_id,
    projectId: row.project_id,
    name: row.name,
    address: row.address ?? '',
    phone: row.phone ?? '',
    url: row.url ?? '',
    comment: row.comment,
    lat: row.lat,
    lng: row.lng,
    colorId: row.color_id ?? null,
    color: row.pin_color ?? null,
    colorLabel: row.pin_color_label ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    photos,
  };
}

function extractPhotoFiles(formData: FormData): File[] {
  const files: File[] = [];
  for (const key of ['photos', 'photo']) {
    for (const value of formData.getAll(key)) {
      if (value instanceof File && value.size > 0) {
        files.push(value);
      }
    }
  }
  return files;
}

function validateImageFiles(files: File[]): string | null {
  if (files.length > MAX_PHOTOS_PER_REQUEST) {
    return `写真は一度に${MAX_PHOTOS_PER_REQUEST}枚までアップロードできます。`;
  }
  for (const file of files) {
    if (!file.type || !file.type.startsWith('image/')) {
      return `画像ファイルのみアップロードできます (${file.name})。`;
    }
    if (file.size > MAX_PHOTO_BYTES) {
      return `画像サイズは10MB以下にしてください (${file.name})。`;
    }
  }
  return null;
}

async function savePhotoFiles(
  db: DatabaseSync,
  uploadsDir: string,
  spotId: number,
  files: File[]
): Promise<void> {
  if (files.length === 0) return;
  await fs.mkdir(uploadsDir, { recursive: true });

  const insertPhoto = db.prepare(
    `INSERT INTO spot_photos (spot_id, filename, original_name, mime_type)
     VALUES (?, ?, ?, ?)`
  );

  for (const file of files) {
    const ext =
      EXT_BY_MIME[file.type.toLowerCase()] ??
      (path.extname(file.name).toLowerCase().match(/^\.[a-z0-9]{1,5}$/)?.[0] ?? '.jpg');
    const filename = `${crypto.randomUUID()}${ext}`;
    const targetPath = path.join(uploadsDir, filename);
    const buffer = Buffer.from(await file.arrayBuffer());
    await fs.writeFile(targetPath, buffer);
    insertPhoto.run(spotId, filename, file.name || filename, file.type);
  }
}

export function createDistrictSpotsRoute(db: DatabaseSync, uploadsDir: string) {
  const app = new Hono();

  // 訪問地点の新規登録
  app.post('/:id/spots', async (c) => {
    const districtId = Number(c.req.param('id'));
    if (!Number.isInteger(districtId) || districtId <= 0) {
      return c.json({ error: '無効な街区IDです。' }, 400);
    }

    const district = db
      .prepare('SELECT id, project_id, status FROM districts WHERE id = ?')
      .get(districtId) as { id: number; project_id: number; status: DistrictStatus } | undefined;

    if (!district) {
      return c.json({ error: '街区が見つかりません。' }, 404);
    }

    if (district.status === 'completed') {
      return c.json(
        { error: 'ロケ完了済みの街区では訪問地点を登録できません。「ロケ再開」を押してから操作してください。' },
        400
      );
    }

    const formData = await c.req.formData().catch(() => null);
    if (!formData) {
      return c.json({ error: 'フォームデータの解析に失敗しました。' }, 400);
    }

    const name = String(formData.get('name') ?? '').trim();
    const address = String(formData.get('address') ?? '').trim();
    const phone = String(formData.get('phone') ?? '').trim();
    const urlCheck = validateOptionalUrl(String(formData.get('url') ?? ''));
    const comment = String(formData.get('comment') ?? '').trim();
    const lat = Number(formData.get('lat'));
    const lng = Number(formData.get('lng'));

    if (!name) {
      return c.json({ error: '訪問場所名を入力してください。' }, 400);
    }
    if (!urlCheck.valid) {
      return c.json({ error: urlCheck.error }, 400);
    }
    if (!isValidLatLng(lat, lng)) {
      return c.json({ error: '有効な緯度・経度を指定してください。' }, 400);
    }

    const colorCheck = resolveValidColorId(db, district.project_id, formData.get('colorId'));
    if (!colorCheck.ok) {
      return c.json({ error: colorCheck.error }, 400);
    }

    const files = extractPhotoFiles(formData);
    const fileError = validateImageFiles(files);
    if (fileError) {
      return c.json({ error: fileError }, 400);
    }

    const result = db
      .prepare(
        `INSERT INTO spots (district_id, project_id, name, address, phone, url, comment, lat, lng, color_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        districtId,
        district.project_id,
        name,
        address,
        phone,
        urlCheck.value,
        comment,
        lat,
        lng,
        colorCheck.colorId
      );

    const spotId = Number(result.lastInsertRowid);
    await savePhotoFiles(db, uploadsDir, spotId, files);
    db.prepare(`UPDATE projects SET updated_at = datetime('now') WHERE id = ?`).run(district.project_id);

    const spot = getSpotWithPhotos(db, spotId);
    return c.json({ spot }, 201);
  });

  return app;
}

export function createSpotsRoute(db: DatabaseSync, uploadsDir: string) {
  const app = new Hono();

  // 訪問地点の更新
  app.put('/:id', async (c) => {
    const spotId = Number(c.req.param('id'));
    if (!Number.isInteger(spotId) || spotId <= 0) {
      return c.json({ error: '無効な訪問地点IDです。' }, 400);
    }

    const existing = db
      .prepare(
        `SELECT s.id, s.district_id, s.project_id, d.status AS district_status, p.scope AS project_scope
         FROM spots s
         INNER JOIN districts d ON d.id = s.district_id
         INNER JOIN projects p ON p.id = s.project_id
         WHERE s.id = ?`
      )
      .get(spotId) as
      | {
          id: number;
          district_id: number;
          project_id: number;
          district_status: DistrictStatus;
          project_scope: ProjectScope;
        }
      | undefined;

    if (!existing) {
      return c.json({ error: '訪問地点が見つかりません。' }, 404);
    }

    if (isSpotDistrictCompleted(db, existing)) {
      return c.json(
        { error: 'ロケ完了済みの街区では訪問地点を編集できません。「ロケ再開」を押してから操作してください。' },
        400
      );
    }

    const formData = await c.req.formData().catch(() => null);
    if (!formData) {
      return c.json({ error: 'フォームデータの解析に失敗しました。' }, 400);
    }

    const name = String(formData.get('name') ?? '').trim();
    const address = String(formData.get('address') ?? '').trim();
    const phone = String(formData.get('phone') ?? '').trim();
    const urlCheck = validateOptionalUrl(String(formData.get('url') ?? ''));
    const comment = String(formData.get('comment') ?? '').trim();
    if (!name) {
      return c.json({ error: '訪問場所名を入力してください。' }, 400);
    }
    if (!urlCheck.valid) {
      return c.json({ error: urlCheck.error }, 400);
    }

    const latRaw = formData.get('lat');
    const lngRaw = formData.get('lng');
    let nextLat: number | null = null;
    let nextLng: number | null = null;
    if (latRaw !== null && lngRaw !== null && String(latRaw).trim() !== '' && String(lngRaw).trim() !== '') {
      const parsedLat = Number(latRaw);
      const parsedLng = Number(lngRaw);
      if (!isValidLatLng(parsedLat, parsedLng)) {
        return c.json({ error: '有効な緯度・経度を指定してください。' }, 400);
      }
      nextLat = parsedLat;
      nextLng = parsedLng;
    }

    const deletePhotoIdsRaw = formData.get('deletePhotoIds');
    let deletePhotoIds: number[] = [];
    if (typeof deletePhotoIdsRaw === 'string' && deletePhotoIdsRaw.trim()) {
      try {
        const parsed = JSON.parse(deletePhotoIdsRaw);
        if (Array.isArray(parsed)) {
          deletePhotoIds = parsed.map(Number).filter((n) => Number.isInteger(n) && n > 0);
        }
      } catch {
        return c.json({ error: 'deletePhotoIds の形式が不正です。' }, 400);
      }
    }

    const files = extractPhotoFiles(formData);
    const fileError = validateImageFiles(files);
    if (fileError) {
      return c.json({ error: fileError }, 400);
    }

    const hasColorIdField = formData.has('colorId');
    let nextColorId: number | null = null;
    if (hasColorIdField) {
      const colorCheck = resolveValidColorId(db, existing.project_id, formData.get('colorId'));
      if (!colorCheck.ok) {
        return c.json({ error: colorCheck.error }, 400);
      }
      nextColorId = colorCheck.colorId;
    }

    const sets = [
      'name = ?',
      'address = ?',
      'phone = ?',
      'url = ?',
      'comment = ?',
      "updated_at = datetime('now')",
    ];
    const params: Array<string | number | null> = [name, address, phone, urlCheck.value, comment];
    if (nextLat !== null && nextLng !== null) {
      sets.push('lat = ?', 'lng = ?');
      params.push(nextLat, nextLng);
    }
    if (hasColorIdField) {
      sets.push('color_id = ?');
      params.push(nextColorId);
    }
    params.push(spotId);
    db.prepare(`UPDATE spots SET ${sets.join(', ')} WHERE id = ?`).run(...params);

    const filesToRemove: string[] = [];
    if (deletePhotoIds.length > 0) {
      const findPhoto = db.prepare(
        'SELECT id, filename FROM spot_photos WHERE id = ? AND spot_id = ?'
      );
      const delPhoto = db.prepare('DELETE FROM spot_photos WHERE id = ? AND spot_id = ?');
      for (const photoId of deletePhotoIds) {
        const row = findPhoto.get(photoId, spotId) as { id: number; filename: string } | undefined;
        if (row) {
          filesToRemove.push(row.filename);
          delPhoto.run(photoId, spotId);
        }
      }
    }

    await savePhotoFiles(db, uploadsDir, spotId, files);
    if (filesToRemove.length > 0) {
      await removePhotoFiles(uploadsDir, filesToRemove);
    }
    db.prepare(`UPDATE projects SET updated_at = datetime('now') WHERE id = ?`).run(existing.project_id);

    const spot = getSpotWithPhotos(db, spotId);
    return c.json({ spot });
  });

  // 訪問地点の座標移動（位置微調整）
  app.patch('/:id/location', async (c) => {
    const spotId = Number(c.req.param('id'));
    if (!Number.isInteger(spotId) || spotId <= 0) {
      return c.json({ error: '無効な訪問地点IDです。' }, 400);
    }

    const existing = db
      .prepare(
        `SELECT s.id, s.project_id, d.status AS district_status, p.scope AS project_scope
         FROM spots s
         INNER JOIN districts d ON d.id = s.district_id
         INNER JOIN projects p ON p.id = s.project_id
         WHERE s.id = ?`
      )
      .get(spotId) as
      | { id: number; project_id: number; district_status: DistrictStatus; project_scope: ProjectScope }
      | undefined;

    if (!existing) {
      return c.json({ error: '訪問地点が見つかりません。' }, 404);
    }

    if (isSpotDistrictCompleted(db, existing)) {
      return c.json(
        { error: 'ロケ完了済みの街区ではピンの位置を変更できません。「ロケ再開」を押してから操作してください。' },
        400
      );
    }

    const body = (await c.req.json().catch(() => null)) as { lat?: unknown; lng?: unknown } | null;
    const lat = Number(body?.lat);
    const lng = Number(body?.lng);
    if (!isValidLatLng(lat, lng)) {
      return c.json({ error: '有効な緯度・経度を指定してください。' }, 400);
    }

    db.prepare(
      `UPDATE spots SET lat = ?, lng = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(lat, lng, spotId);
    db.prepare(`UPDATE projects SET updated_at = datetime('now') WHERE id = ?`).run(existing.project_id);

    const spot = getSpotWithPhotos(db, spotId);
    return c.json({ spot });
  });

  // 訪問地点の削除
  app.delete('/:id', async (c) => {
    const spotId = Number(c.req.param('id'));
    if (!Number.isInteger(spotId) || spotId <= 0) {
      return c.json({ error: '無効な訪問地点IDです。' }, 400);
    }

    const existing = db
      .prepare(
        `SELECT s.id, s.project_id, d.status AS district_status, p.scope AS project_scope
         FROM spots s
         INNER JOIN districts d ON d.id = s.district_id
         INNER JOIN projects p ON p.id = s.project_id
         WHERE s.id = ?`
      )
      .get(spotId) as
      | { id: number; project_id: number; district_status: DistrictStatus; project_scope: ProjectScope }
      | undefined;

    if (!existing) {
      return c.json({ error: '訪問地点が見つかりません。' }, 404);
    }

    if (isSpotDistrictCompleted(db, existing)) {
      return c.json(
        { error: 'ロケ完了済みの街区では訪問地点を削除できません。「ロケ再開」を押してから操作してください。' },
        400
      );
    }

    const photos = db
      .prepare('SELECT filename FROM spot_photos WHERE spot_id = ?')
      .all(spotId) as unknown as Array<{ filename: string }>;

    db.prepare('DELETE FROM spots WHERE id = ?').run(spotId);
    db.prepare(`UPDATE projects SET updated_at = datetime('now') WHERE id = ?`).run(existing.project_id);

    if (photos.length > 0) {
      await removePhotoFiles(
        uploadsDir,
        photos.map((p) => p.filename)
      );
    }

    return c.json({ deleted: true, id: spotId });
  });

  return app;
}
