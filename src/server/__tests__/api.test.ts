import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  DistrictDetail,
  GeoJsonFeature,
  MunicipalityMaster,
  ProjectDetail,
  ProjectSummary,
  ReverseGeocodeResult,
  SpotItem,
} from '../../shared/types.js';
import { createApp } from '../app.js';
import { createDatabase, type AppDatabase } from '../db.js';
import { dissolveGeometry, subtractContainedDistricts } from '../dissolve.js';
import type { ExportFeatureCollection } from '../geojson.js';
import { isSubAreaCandidate, type LoaFetcher } from '../loa.js';
import { pointInGeometry, type ExternalReverseGeocoder } from '../reverse-geocode.js';

const TEST_MUNICIPALITIES: MunicipalityMaster[] = [
  {
    prefecture: '千葉県',
    municipality: '柏市',
    fullName: '千葉県柏市',
    loaUri: 'https://uedayou.net/loa/千葉県柏市',
  },
  {
    prefecture: '千葉県',
    municipality: '千葉市中央区',
    fullName: '千葉県千葉市中央区',
    loaUri: 'https://uedayou.net/loa/千葉県千葉市中央区',
  },
  {
    prefecture: '東京都',
    municipality: '新宿区',
    fullName: '東京都新宿区',
    loaUri: 'https://uedayou.net/loa/東京都新宿区',
  },
];

function makeSquareFeature(
  uri: string,
  town: string,
  fullName: string,
  baseLng: number,
  baseLat: number
): GeoJsonFeature {
  return {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [baseLng, baseLat],
          [baseLng + 0.01, baseLat],
          [baseLng + 0.01, baseLat + 0.01],
          [baseLng, baseLat + 0.01],
          [baseLng, baseLat],
        ],
      ],
    },
    properties: {
      uri,
      town,
      notation: fullName,
    },
  };
}

const mockLoaFetcher: LoaFetcher = {
  async fetchTownUris(municipalityUri: string): Promise<string[]> {
    if (municipalityUri.endsWith('柏市')) {
      return [
        'https://uedayou.net/loa/千葉県柏市あけぼの',
        'https://uedayou.net/loa/千葉県柏市旭町',
      ];
    }
    if (municipalityUri.endsWith('新宿区')) {
      return ['https://uedayou.net/loa/東京都新宿区歌舞伎町'];
    }
    return ['https://uedayou.net/loa/千葉県千葉市中央区旭町'];
  },
  async fetchDistrictGeoJson(townUri: string): Promise<GeoJsonFeature | null> {
    if (townUri.endsWith('あけぼの1丁目')) {
      return {
        ...makeSquareFeature(townUri, 'あけぼの', '千葉県柏市あけぼの1丁目', 139.96, 35.86),
        properties: {
          uri: townUri,
          town: 'あけぼの',
          chome: '1',
          notation: '千葉県柏市あけぼの1丁目',
        },
      };
    }
    if (townUri.endsWith('あけぼの')) {
      return makeSquareFeature(townUri, 'あけぼの', '千葉県柏市あけぼの', 139.96, 35.86);
    }
    if (townUri.endsWith('旭町') && townUri.includes('柏市')) {
      return makeSquareFeature(townUri, '旭町', '千葉県柏市旭町', 139.95, 35.85);
    }
    if (townUri.endsWith('千葉県柏市')) {
      return makeSquareFeature(townUri, '柏市', '千葉県柏市', 139.95, 35.85);
    }
    if (townUri.endsWith('歌舞伎町')) {
      return makeSquareFeature(townUri, '歌舞伎町', '東京都新宿区歌舞伎町', 139.70, 35.69);
    }
    return makeSquareFeature(townUri, '旭町', '千葉県千葉市中央区旭町', 140.13, 35.60);
  },
  async fetchSubAreaUris(townUri: string): Promise<string[]> {
    if (townUri.endsWith('あけぼの')) {
      return [
        'https://uedayou.net/loa/千葉県柏市あけぼの1丁目',
        'https://uedayou.net/loa/千葉県柏市あけぼの1', // 番地は除外されるはず
      ];
    }
    return [];
  },
};

async function waitForProjectReady(
  app: ReturnType<typeof createApp>,
  projectId: number
): Promise<ProjectDetail> {
  for (let i = 0; i < 40; i++) {
    const res = await app.request(`/api/projects/${projectId}`);
    expect(res.status).toBe(200);
    const detail = (await res.json()) as ProjectDetail;
    if (detail.loadStatus === 'ready') return detail;
    if (detail.loadStatus === 'error') {
      throw new Error(`Project failed to load: ${detail.loadError}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('Timed out waiting for project districts to load');
}

describe('◯◯ヤッホー API 統合テスト', () => {
  let db: AppDatabase;
  let uploadsDir: string;
  let app: ReturnType<typeof createApp>;

  const mockExternalReverseGeocoder: ExternalReverseGeocoder = async (lat, lng) => {
    if (Math.abs(lat - 35.6809591) < 0.01 && Math.abs(lng - 139.7673068) < 0.01) {
      return {
        address: '東京都千代田区',
        prefecture: '東京都',
        municipality: '千代田区',
        town: '',
        source: 'open-reverse-geocoder',
      };
    }
    return null;
  };

  beforeEach(async () => {
    uploadsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yahhoh-test-'));
    db = createDatabase(':memory:');
    app = createApp({
      db: db.raw,
      municipalities: TEST_MUNICIPALITIES,
      uploadsDir,
      loaFetcher: mockLoaFetcher,
      externalReverseGeocoder: mockExternalReverseGeocoder,
    });
  });

  afterEach(async () => {
    db.close();
    await fs.rm(uploadsDir, { recursive: true, force: true });
  });

  it('市区町村オートコンプリート検索（都道府県・市区町村・政令市の区）', async () => {
    const res1 = await app.request('/api/municipalities?q=柏');
    expect(res1.status).toBe(200);
    const data1 = (await res1.json()) as { items: MunicipalityMaster[] };
    expect(data1.items).toHaveLength(1);
    expect(data1.items[0].fullName).toBe('千葉県柏市');

    const res2 = await app.request('/api/municipalities?q=千葉市 中央区');
    expect(res2.status).toBe(200);
    const data2 = (await res2.json()) as { items: MunicipalityMaster[] };
    expect(data2.items).toHaveLength(1);
    expect(data2.items[0].fullName).toBe('千葉県千葉市中央区');
  });

  it('プロジェクト作成・重複防止・先頭追加順・削除', async () => {
    // 1件目: 柏市
    const create1 = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[0].loaUri }),
    });
    expect(create1.status).toBe(201);
    const p1 = ((await create1.json()) as { project: ProjectSummary }).project;
    await waitForProjectReady(app, p1.id);

    // 重複作成は 409
    const dup = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[0].loaUri }),
    });
    expect(dup.status).toBe(409);
    const dupBody = (await dup.json()) as { existingProjectId: number };
    expect(dupBody.existingProjectId).toBe(p1.id);

    // 2件目: 新宿区（一覧の先頭に来る）
    const create2 = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[2].loaUri }),
    });
    expect(create2.status).toBe(201);
    const p2 = ((await create2.json()) as { project: ProjectSummary }).project;
    await waitForProjectReady(app, p2.id);

    const listRes = await app.request('/api/projects');
    const listBody = (await listRes.json()) as { items: ProjectSummary[] };
    expect(listBody.items.map((p) => p.id)).toEqual([p2.id, p1.id]);

    // 削除
    const delRes = await app.request(`/api/projects/${p2.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    const listRes2 = await app.request('/api/projects');
    const listBody2 = (await listRes2.json()) as { items: ProjectSummary[] };
    expect(listBody2.items.map((p) => p.id)).toEqual([p1.id]);
  });

  it('街区ステータス遷移・訪問地点CRUD（複数写真）・ロケ完了ロック・リセット動作', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[0].loaUri }),
    });
    const project = ((await createRes.json()) as { project: ProjectSummary }).project;
    const loaded = await waitForProjectReady(app, project.id);
    expect(loaded.districts).toHaveLength(2);

    const district = loaded.districts[0];
    expect(district.status).toBe('unvisited');

    // unvisited -> selected
    const st1 = await app.request(`/api/districts/${district.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'selected' }),
    });
    expect(st1.status).toBe(200);

    // 訪問地点を複数写真付きで登録
    const fdCreate = new FormData();
    fdCreate.append('name', 'ヤッホーカフェ');
    fdCreate.append('comment', 'コーヒーが美味しい');
    fdCreate.append('lat', '35.862');
    fdCreate.append('lng', '139.963');
    fdCreate.append('photos', new File([Buffer.from('fake-png-1')], 'a.png', { type: 'image/png' }));
    fdCreate.append('photos', new File([Buffer.from('fake-png-2')], 'b.png', { type: 'image/png' }));

    const spotCreateRes = await app.request(`/api/districts/${district.id}/spots`, {
      method: 'POST',
      body: fdCreate,
    });
    expect(spotCreateRes.status).toBe(201);
    const createdSpot = ((await spotCreateRes.json()) as { spot: SpotItem }).spot;
    expect(createdSpot.name).toBe('ヤッホーカフェ');
    expect(createdSpot.photos).toHaveLength(2);

    // アップロードされた画像ファイルが取得できる
    const photoUrl = createdSpot.photos[0].url;
    const imgRes = await app.request(photoUrl);
    expect(imgRes.status).toBe(200);

    // 訪問地点の更新＋写真1枚削除＋1枚追加
    const fdUpdate = new FormData();
    fdUpdate.append('name', 'ヤッホーカフェ本店');
    fdUpdate.append('comment', '更新コメント');
    fdUpdate.append('deletePhotoIds', JSON.stringify([createdSpot.photos[0].id]));
    fdUpdate.append('photos', new File([Buffer.from('fake-jpg-3')], 'c.jpg', { type: 'image/jpeg' }));

    const spotUpdateRes = await app.request(`/api/spots/${createdSpot.id}`, {
      method: 'PUT',
      body: fdUpdate,
    });
    expect(spotUpdateRes.status).toBe(200);
    const updatedSpot = ((await spotUpdateRes.json()) as { spot: SpotItem }).spot;
    expect(updatedSpot.name).toBe('ヤッホーカフェ本店');
    expect(updatedSpot.photos).toHaveLength(2);
    expect(updatedSpot.photos.some((p) => p.id === createdSpot.photos[0].id)).toBe(false);

    // ロケ完了にする -> 訪問地点の新規登録・編集・削除が 400 でブロックされる
    const st2 = await app.request(`/api/districts/${district.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'completed' }),
    });
    expect(st2.status).toBe(200);

    const fdBlocked = new FormData();
    fdBlocked.append('name', '登録不可の店');
    fdBlocked.append('lat', '35.861');
    fdBlocked.append('lng', '139.961');
    const blockedRes = await app.request(`/api/districts/${district.id}/spots`, {
      method: 'POST',
      body: fdBlocked,
    });
    expect(blockedRes.status).toBe(400);

    const blockedDel = await app.request(`/api/spots/${createdSpot.id}`, { method: 'DELETE' });
    expect(blockedDel.status).toBe(400);

    // ロケ地リセット (deleteSpots: false) -> 街区は灰色になるが訪問地点は残る
    const resetKeep = await app.request(`/api/projects/${project.id}/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deleteSpots: false }),
    });
    expect(resetKeep.status).toBe(200);
    const afterKeep = (await (await app.request(`/api/districts/${district.id}`)).json()) as DistrictDetail;
    expect(afterKeep.status).toBe('unvisited');
    expect(afterKeep.spots).toHaveLength(1);

    // ロケ再開後に新規登録できることを確認
    const spot2Fd = new FormData();
    spot2Fd.append('name', '再開後の店');
    spot2Fd.append('lat', '35.864');
    spot2Fd.append('lng', '139.964');
    const spot2Res = await app.request(`/api/districts/${district.id}/spots`, {
      method: 'POST',
      body: spot2Fd,
    });
    expect(spot2Res.status).toBe(201);

    // ロケ地リセット (deleteSpots: true) -> 訪問地点と写真ファイルも削除される
    const photoFilesBefore = await fs.readdir(uploadsDir);
    expect(photoFilesBefore.length).toBeGreaterThan(0);

    const resetDel = await app.request(`/api/projects/${project.id}/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deleteSpots: true }),
    });
    expect(resetDel.status).toBe(200);
    const afterDel = (await (await app.request(`/api/districts/${district.id}`)).json()) as DistrictDetail;
    expect(afterDel.spots).toHaveLength(0);

    const photoFilesAfter = await fs.readdir(uploadsDir);
    expect(photoFilesAfter).toHaveLength(0);
  });

  it('旧スキーマの spots テーブルに対して address / phone カラムを自動マイグレーションする (#3)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yahhoh-migrate-'));
    const legacyDbPath = path.join(tmpDir, 'legacy.db');
    try {
      const legacy = new DatabaseSync(legacyDbPath);
      legacy.exec(`
        CREATE TABLE projects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          prefecture TEXT NOT NULL,
          municipality TEXT NOT NULL,
          loa_uri TEXT NOT NULL UNIQUE,
          load_status TEXT NOT NULL DEFAULT 'loading',
          load_total INTEGER NOT NULL DEFAULT 0,
          load_done INTEGER NOT NULL DEFAULT 0,
          load_error TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE districts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          full_name TEXT NOT NULL,
          loa_uri TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'unvisited',
          geojson TEXT NOT NULL,
          center_lat REAL NOT NULL,
          center_lng REAL NOT NULL,
          bbox TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(project_id, loa_uri)
        );
        CREATE TABLE spots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          district_id INTEGER NOT NULL,
          project_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          comment TEXT NOT NULL DEFAULT '',
          lat REAL NOT NULL,
          lng REAL NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO projects (id, name, prefecture, municipality, loa_uri, load_status)
        VALUES (1, '千葉県柏市', '千葉県', '柏市', 'https://uedayou.net/loa/千葉県柏市', 'ready');
        INSERT INTO districts (id, project_id, name, full_name, loa_uri, status, geojson, center_lat, center_lng, bbox)
        VALUES (1, 1, 'あけぼの', '千葉県柏市あけぼの', 'https://uedayou.net/loa/千葉県柏市あけぼの', 'selected', '{"type":"Polygon","coordinates":[[[139.96,35.86],[139.97,35.86],[139.97,35.87],[139.96,35.87],[139.96,35.86]]]}', 35.865, 139.965, '[139.96,35.86,139.97,35.87]');
        INSERT INTO spots (id, district_id, project_id, name, comment, lat, lng)
        VALUES (1, 1, 1, '既存スポット', '旧データ', 35.862, 139.963);
      `);
      legacy.close();

      const migrated = createDatabase(legacyDbPath);
      const row = migrated.raw
        .prepare('SELECT name, address, phone FROM spots WHERE id = 1')
        .get() as { name: string; address: string; phone: string };
      expect(row).toEqual({ name: '既存スポット', address: '', phone: '' });
      migrated.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('住所・電話番号の登録更新、位置微調整API、GeoJSONエクスポート (#2, #3, #4)', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[0].loaUri }),
    });
    const project = ((await createRes.json()) as { project: ProjectSummary }).project;
    const loaded = await waitForProjectReady(app, project.id);
    const district = loaded.districts[0];

    await app.request(`/api/districts/${district.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'selected' }),
    });

    // 住所・電話番号付きで訪問地点を作成
    const fd = new FormData();
    fd.append('name', '東葛ラーメン');
    fd.append('address', '千葉県柏市あけぼの1-2-3');
    fd.append('phone', '04-7100-1234');
    fd.append('comment', '醤油がうまい');
    fd.append('lat', '35.862');
    fd.append('lng', '139.963');
    fd.append('photos', new File([Buffer.from('fake-img')], 'ramen.jpg', { type: 'image/jpeg' }));

    const createSpotRes = await app.request(`/api/districts/${district.id}/spots`, {
      method: 'POST',
      body: fd,
    });
    expect(createSpotRes.status).toBe(201);
    const created = ((await createSpotRes.json()) as { spot: SpotItem }).spot;
    expect(created.address).toBe('千葉県柏市あけぼの1-2-3');
    expect(created.phone).toBe('04-7100-1234');

    // PATCH /api/spots/:id/location で位置微調整
    const badLoc = await app.request(`/api/spots/${created.id}/location`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat: 999, lng: 139.96 }),
    });
    expect(badLoc.status).toBe(400);

    const moveRes = await app.request(`/api/spots/${created.id}/location`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat: 35.8645, lng: 139.9655 }),
    });
    expect(moveRes.status).toBe(200);
    const moved = ((await moveRes.json()) as { spot: SpotItem }).spot;
    expect(moved.lat).toBeCloseTo(35.8645, 6);
    expect(moved.lng).toBeCloseTo(139.9655, 6);

    // PUT /api/spots/:id で住所・電話番号・座標を更新
    const updFd = new FormData();
    updFd.append('name', '東葛ラーメン本店');
    updFd.append('address', '千葉県柏市あけぼの2-3-4');
    updFd.append('phone', '04-7100-9999');
    updFd.append('comment', '移転後');
    updFd.append('lat', '35.865');
    updFd.append('lng', '139.966');
    const updRes = await app.request(`/api/spots/${created.id}`, {
      method: 'PUT',
      body: updFd,
    });
    expect(updRes.status).toBe(200);
    const updated = ((await updRes.json()) as { spot: SpotItem }).spot;
    expect(updated.address).toBe('千葉県柏市あけぼの2-3-4');
    expect(updated.phone).toBe('04-7100-9999');
    expect(updated.lat).toBeCloseTo(35.865, 6);
    expect(updated.lng).toBeCloseTo(139.966, 6);

    // プロジェクト GeoJSON エクスポート（全2街区 + 1訪問地点 = 3 features）
    const projExport = await app.request(`/api/projects/${project.id}/export/geojson`);
    expect(projExport.status).toBe(200);
    expect(projExport.headers.get('content-type')).toContain('application/geo+json');
    expect(projExport.headers.get('content-disposition')).toContain('attachment;');
    expect(projExport.headers.get('content-disposition')).toContain(`project-${project.id}.geojson`);

    const projGeo = (await projExport.json()) as ExportFeatureCollection;
    expect(projGeo.type).toBe('FeatureCollection');
    expect(projGeo.features).toHaveLength(3);
    expect(projGeo.features.filter((f) => f.properties.featureType === 'district')).toHaveLength(2);
    const projSpot = projGeo.features.find((f) => f.properties.featureType === 'spot');
    expect(projSpot?.geometry).toEqual({ type: 'Point', coordinates: [139.966, 35.865] });
    expect(projSpot?.properties.address).toBe('千葉県柏市あけぼの2-3-4');
    expect(projSpot?.properties.phone).toBe('04-7100-9999');
    expect(projSpot?.properties.photoCount).toBe(1);

    // 街区 GeoJSON エクスポート（1街区 + 1訪問地点 = 2 features）
    const distExport = await app.request(`/api/districts/${district.id}/export/geojson`);
    expect(distExport.status).toBe(200);
    expect(distExport.headers.get('content-type')).toContain('application/geo+json');
    expect(distExport.headers.get('content-disposition')).toContain(`district-${district.id}.geojson`);
    const distGeo = (await distExport.json()) as ExportFeatureCollection;
    expect(distGeo.features).toHaveLength(2);

    // ロケ完了時は PATCH /api/spots/:id/location が 400 でブロックされる
    await app.request(`/api/districts/${district.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'completed' }),
    });
    const blockedMove = await app.request(`/api/spots/${created.id}/location`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat: 35.861, lng: 139.961 }),
    });
    expect(blockedMove.status).toBe(400);
  });

  it('pointInGeometry は通常ポリゴンおよび穴あきポリゴンを正しく判定する (#5)', () => {
    const polygonWithHole = {
      type: 'Polygon' as const,
      coordinates: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10],
          [0, 0],
        ],
        [
          [3, 3],
          [7, 3],
          [7, 7],
          [3, 7],
          [3, 3],
        ],
      ],
    };
    expect(pointInGeometry(1, 1, polygonWithHole)).toBe(true);
    expect(pointInGeometry(5, 5, polygonWithHole)).toBe(false);
    expect(pointInGeometry(12, 5, polygonWithHole)).toBe(false);
  });

  it('逆ジオコーディングAPIとロケ決定取り消し (#5, #6)', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[0].loaUri }),
    });
    const project = ((await createRes.json()) as { project: ProjectSummary }).project;
    const loaded = await waitForProjectReady(app, project.id);
    const district = loaded.districts[0]; // あけぼの [139.96..139.97, 35.86..35.87]

    // 不正パラメータ -> 400
    const badRes = await app.request('/api/reverse-geocode?lat=abc&lng=139.96');
    expect(badRes.status).toBe(400);

    // 保有ポリゴン内 -> 丁目サブポリゴンが展開され source: 'polygon' で丁目まで返る
    const polyRes = await app.request(
      `/api/reverse-geocode?lat=35.865&lng=139.965&projectId=${project.id}`
    );
    expect(polyRes.status).toBe(200);
    const polyBody = (await polyRes.json()) as ReverseGeocodeResult;
    expect(polyBody).toEqual({
      address: '千葉県柏市あけぼの1丁目',
      prefecture: '千葉県',
      municipality: '柏市',
      town: 'あけぼの1丁目',
      source: 'polygon',
    });

    // 保有ポリゴン外 -> open-reverse-geocoder フォールバック
    const extRes = await app.request(
      `/api/reverse-geocode?lat=35.6809591&lng=139.7673068&projectId=${project.id}`
    );
    expect(extRes.status).toBe(200);
    const extBody = (await extRes.json()) as ReverseGeocodeResult;
    expect(extBody).toEqual({
      address: '東京都千代田区',
      prefecture: '東京都',
      municipality: '千代田区',
      town: '',
      source: 'open-reverse-geocoder',
    });

    // 該当なし -> 404
    const notFoundRes = await app.request('/api/reverse-geocode?lat=0&lng=0');
    expect(notFoundRes.status).toBe(404);

    // ロケ決定 -> 決定取消 (selected -> unvisited) と集計更新の確認 (#6)
    await app.request(`/api/districts/${district.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'selected' }),
    });
    const afterSelect = (await (
      await app.request(`/api/projects/${project.id}`)
    ).json()) as ProjectDetail;
    expect(afterSelect.selectedDistricts).toBe(1);
    expect(afterSelect.unvisitedDistricts).toBe(1);

    const cancelRes = await app.request(`/api/districts/${district.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'unvisited' }),
    });
    expect(cancelRes.status).toBe(200);
    const afterCancel = (await (
      await app.request(`/api/projects/${project.id}`)
    ).json()) as ProjectDetail;
    expect(afterCancel.selectedDistricts).toBe(0);
    expect(afterCancel.unvisitedDistricts).toBe(2);
    expect(afterCancel.districts.find((d) => d.id === district.id)?.status).toBe('unvisited');
  });

  it('isSubAreaCandidate は丁目・小字のみを通し、番地・数字のみを除外する (#8)', () => {
    expect(isSubAreaCandidate('東京都練馬区三原台', '東京都練馬区三原台1丁目')).toBe(true);
    expect(isSubAreaCandidate('北海道旭川市1条通', '北海道旭川市1条通12丁目')).toBe(true);
    expect(isSubAreaCandidate('千葉県柏市あかね町', '千葉県柏市あかね町1')).toBe(false);
    expect(isSubAreaCandidate('東京都練馬区三原台', '東京都練馬区三原台1番地')).toBe(false);
    expect(isSubAreaCandidate('東京都練馬区三原台', '東京都練馬区三原台3号')).toBe(false);
    expect(isSubAreaCandidate('東京都練馬区三原台', '東京都練馬区三原台無番地')).toBe(false);
    expect(isSubAreaCandidate('東京都練馬区三原台', '東京都練馬区三原台')).toBe(false);
  });

  it('丁目サブポリゴンの展開・GeoJSON出力・PDF出力 (#8, #9)', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[0].loaUri }),
    });
    const project = ((await createRes.json()) as { project: ProjectSummary }).project;
    const loaded = await waitForProjectReady(app, project.id);
    const akebono = loaded.districts.find((d) => d.name === 'あけぼの')!;

    // GET /api/districts/:id で丁目サブポリゴンがオンデマンド取得される（番地 "あけぼの1" は除外）
    const distRes = await app.request(`/api/districts/${akebono.id}`);
    expect(distRes.status).toBe(200);
    const distBody = (await distRes.json()) as DistrictDetail;
    expect(distBody.subpolygons).toHaveLength(1);
    expect(distBody.subpolygons[0].fullName).toBe('千葉県柏市あけぼの1丁目');

    // GeoJSON エクスポートに featureType: 'subdistrict' が含まれる
    const geoRes = await app.request(`/api/projects/${project.id}/export/geojson`);
    expect(geoRes.status).toBe(200);
    const geo = (await geoRes.json()) as ExportFeatureCollection;
    const subFeatures = geo.features.filter((f) => f.properties.featureType === 'subdistrict');
    expect(subFeatures).toHaveLength(1);
    expect(subFeatures[0].properties.fullName).toBe('千葉県柏市あけぼの1丁目');

    // PDF 出力 (1x1)
    const pdf1Res = await app.request(
      `/api/projects/${project.id}/export/pdf?paperSize=A4&orientation=auto&grid=1x1&includeIndex=false`
    );
    expect(pdf1Res.status).toBe(200);
    expect(pdf1Res.headers.get('content-type')).toBe('application/pdf');
    expect(pdf1Res.headers.get('content-disposition')).toContain(`project-${project.id}-map.pdf`);
    const pdf1Buf = Buffer.from(await pdf1Res.arrayBuffer());
    expect(pdf1Buf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf1Buf.length).toBeGreaterThan(1000);

    // PDF 出力 (2x2 + 全体索引図)
    const pdf2Res = await app.request(
      `/api/projects/${project.id}/export/pdf?paperSize=A3&orientation=landscape&grid=2x2&includeIndex=true`
    );
    expect(pdf2Res.status).toBe(200);
    expect(pdf2Res.headers.get('content-type')).toBe('application/pdf');
    const pdf2Buf = Buffer.from(await pdf2Res.arrayBuffer());
    expect(pdf2Buf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf2Buf.length).toBeGreaterThan(1000);
  });

  it('dissolveGeometry と既存未ディゾルブ街区の自動結合', async () => {
    // 隣接する2矩形の MultiPolygon -> 1つの Polygon に結合される
    const adjacent = {
      type: 'MultiPolygon' as const,
      coordinates: [
        [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
        [[[1, 0], [2, 0], [2, 1], [1, 1], [1, 0]]],
      ],
    };
    const merged = dissolveGeometry(adjacent);
    expect(merged.type).toBe('Polygon');

    // 離れた2矩形（飛地） -> MultiPolygon のまま維持される
    const disjoint = {
      type: 'MultiPolygon' as const,
      coordinates: [
        [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]],
        [[[5, 5], [6, 5], [6, 6], [5, 6], [5, 5]]],
      ],
    };
    const kept = dissolveGeometry(disjoint);
    expect(kept.type).toBe('MultiPolygon');
    expect((kept.coordinates as number[][][][]).length).toBe(2);

    // 既存 DB に dissolved = 0 の MultiPolygon を直接挿入 -> GET /api/projects/:id で自動結合される
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[0].loaUri }),
    });
    const project = ((await createRes.json()) as { project: ProjectSummary }).project;
    await waitForProjectReady(app, project.id);

    db.raw
      .prepare(
        `UPDATE districts SET geojson = ?, center_lat = 0, center_lng = 0, dissolved = 0 WHERE project_id = ? AND name = 'あけぼの'`
      )
      .run(JSON.stringify(adjacent), project.id);

    const afterRes = await app.request(`/api/projects/${project.id}`);
    expect(afterRes.status).toBe(200);
    const afterDetail = (await afterRes.json()) as ProjectDetail;
    const akebono = afterDetail.districts.find((d) => d.name === 'あけぼの')!;
    expect(akebono.geojson.type).toBe('Polygon');
    expect(akebono.centerLng).toBeCloseTo(1, 5);
    expect(akebono.centerLat).toBeCloseTo(0.5, 5);
  });

  it('丁目あり本体＋丁目なし飛び地が混在する街区の逆ジオコーディング (#11)', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[0].loaUri }),
    });
    const project = ((await createRes.json()) as { project: ProjectSummary }).project;
    await waitForProjectReady(app, project.id);

    // あけぼのを「1丁目領域 (139.96..139.97, 35.86..35.87)」＋「丁目なし飛び地 (140.00..140.01, 35.88..35.89)」の MultiPolygon に設定
    const mixedMulti = {
      type: 'MultiPolygon' as const,
      coordinates: [
        [[[139.96, 35.86], [139.97, 35.86], [139.97, 35.87], [139.96, 35.87], [139.96, 35.86]]],
        [[[140.0, 35.88], [140.01, 35.88], [140.01, 35.89], [140.0, 35.89], [140.0, 35.88]]],
      ],
    };
    const mixedBBox = [139.96, 35.86, 140.01, 35.89];
    db.raw
      .prepare(
        `UPDATE districts SET geojson = ?, bbox = ?, dissolved = 1, subpolygons_loaded = 0 WHERE project_id = ? AND name = 'あけぼの'`
      )
      .run(JSON.stringify(mixedMulti), JSON.stringify(mixedBBox), project.id);

    // 1丁目領域内 -> 丁目付き住所が返る
    const inChome = await app.request(
      `/api/reverse-geocode?lat=35.865&lng=139.965&projectId=${project.id}`
    );
    expect(inChome.status).toBe(200);
    expect(await inChome.json()).toEqual({
      address: '千葉県柏市あけぼの1丁目',
      prefecture: '千葉県',
      municipality: '柏市',
      town: 'あけぼの1丁目',
      source: 'polygon',
    });

    // 丁目なし飛び地内 -> 親街区住所（丁目なし）が返る
    const inExclave = await app.request(
      `/api/reverse-geocode?lat=35.885&lng=140.005&projectId=${project.id}`
    );
    expect(inExclave.status).toBe(200);
    expect(await inExclave.json()).toEqual({
      address: '千葉県柏市あけぼの',
      prefecture: '千葉県',
      municipality: '柏市',
      town: 'あけぼの',
      source: 'polygon',
    });
  });

  it('subtractContainedDistricts と街歩き地図表示時のみの内包街区くり抜き (#12)', async () => {
    // 単体テスト: 内包街区のみくり抜かれ、隣接街区は対象外
    const outer = {
      type: 'Polygon' as const,
      coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]],
    };
    const inner = {
      type: 'Polygon' as const,
      coordinates: [[[2, 2], [4, 2], [4, 4], [2, 4], [2, 2]]],
    };
    const adjacent = {
      type: 'Polygon' as const,
      coordinates: [[[10, 0], [15, 0], [15, 10], [10, 10], [10, 0]]],
    };

    const sub = subtractContainedDistricts(outer, [0, 0, 10, 10], [
      { name: '内側街区', geojson: inner, bbox: [2, 2, 4, 4] },
      { name: '隣接街区', geojson: adjacent, bbox: [10, 0, 15, 10] },
    ]);
    expect(sub.excludedNames).toEqual(['内側街区']);
    expect(sub.geometry.type).toBe('Polygon');
    expect((sub.geometry.coordinates as number[][][]).length).toBe(2); // 外周1 + 穴1

    // API 統合テスト: 街歩き地図 (GET /api/districts/:id) のみくり抜かれ、DB/一覧/GeoJSONは元のまま
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[0].loaUri }),
    });
    const project = ((await createRes.json()) as { project: ProjectSummary }).project;
    const loaded = await waitForProjectReady(app, project.id);
    const outerDist = loaded.districts.find((d) => d.name === 'あけぼの')!;
    const innerDist = loaded.districts.find((d) => d.name === '旭町')!;

    db.raw
      .prepare('UPDATE districts SET geojson = ?, bbox = ?, subpolygons_loaded = 1 WHERE id = ?')
      .run(JSON.stringify(outer), JSON.stringify([0, 0, 10, 10]), outerDist.id);
    db.raw
      .prepare('UPDATE districts SET geojson = ?, bbox = ?, subpolygons_loaded = 1 WHERE id = ?')
      .run(JSON.stringify(inner), JSON.stringify([2, 2, 4, 4]), innerDist.id);

    // 街歩き地図 API -> 穴リングあり + excludedDistrictNames
    const detailRes = await app.request(`/api/districts/${outerDist.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as DistrictDetail;
    expect(detail.excludedDistrictNames).toEqual(['旭町']);
    expect(detail.geojson.type).toBe('Polygon');
    expect((detail.geojson.coordinates as number[][][]).length).toBe(2);

    // 市区町村一覧 API -> 穴リングなし（元形状のまま）
    const projRes = await app.request(`/api/projects/${project.id}`);
    const projDetail = (await projRes.json()) as ProjectDetail;
    const rawOuter = projDetail.districts.find((d) => d.id === outerDist.id)!;
    expect((rawOuter.geojson.coordinates as number[][][]).length).toBe(1);

    // GeoJSON エクスポート -> 穴リングなし（元形状のまま）
    const exportRes = await app.request(`/api/districts/${outerDist.id}/export/geojson`);
    const exportGeo = (await exportRes.json()) as ExportFeatureCollection;
    const exportedOuter = exportGeo.features.find((f) => f.properties.featureType === 'district')!;
    expect((exportedOuter.geometry.coordinates as number[][][]).length).toBe(1);

    // DB も未変更
    const dbRow = db.raw
      .prepare('SELECT geojson FROM districts WHERE id = ?')
      .get(outerDist.id) as { geojson: string };
    expect((JSON.parse(dbRow.geojson).coordinates as number[][][]).length).toBe(1);
  });

  it('訪問地のURL登録・更新・不正URL拒否・GeoJSON出力・旧DBマイグレーション (#14)', async () => {
    // 旧スキーマ DB からの scope / url マイグレーション
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yahhoh-mig14-'));
    const legacyPath = path.join(tmpDir, 'legacy14.db');
    try {
      const legacy = new DatabaseSync(legacyPath);
      legacy.exec(`
        CREATE TABLE projects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          prefecture TEXT NOT NULL,
          municipality TEXT NOT NULL,
          loa_uri TEXT NOT NULL UNIQUE,
          load_status TEXT NOT NULL DEFAULT 'loading',
          load_total INTEGER NOT NULL DEFAULT 0,
          load_done INTEGER NOT NULL DEFAULT 0,
          load_error TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE spots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          district_id INTEGER NOT NULL,
          project_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          address TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          comment TEXT NOT NULL DEFAULT '',
          lat REAL NOT NULL,
          lng REAL NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO projects (id, name, prefecture, municipality, loa_uri, load_status)
        VALUES (1, '千葉県柏市', '千葉県', '柏市', 'https://uedayou.net/loa/千葉県柏市', 'ready');
        INSERT INTO spots (id, district_id, project_id, name, lat, lng)
        VALUES (1, 1, 1, '旧スポット', 35.86, 139.96);
      `);
      legacy.close();
      const migrated = createDatabase(legacyPath);
      const pRow = migrated.raw.prepare('SELECT scope FROM projects WHERE id = 1').get() as { scope: string };
      const sRow = migrated.raw.prepare('SELECT url FROM spots WHERE id = 1').get() as { url: string };
      expect(pRow.scope).toBe('district');
      expect(sRow.url).toBe('');
      migrated.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }

    // API での URL 登録・不正 URL 拒否・更新・GeoJSON 出力
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[0].loaUri }),
    });
    const project = ((await createRes.json()) as { project: ProjectSummary }).project;
    const loaded = await waitForProjectReady(app, project.id);
    const district = loaded.districts[0];

    // 不正スキーム javascript: は 400
    const badFd = new FormData();
    badFd.append('name', '危険な店');
    badFd.append('url', 'javascript:alert(1)');
    badFd.append('lat', '35.862');
    badFd.append('lng', '139.962');
    const badRes = await app.request(`/api/districts/${district.id}/spots`, {
      method: 'POST',
      body: badFd,
    });
    expect(badRes.status).toBe(400);

    // 正常 URL 登録
    const okFd = new FormData();
    okFd.append('name', '公式ページあり店');
    okFd.append('url', 'https://example.com/shop');
    okFd.append('lat', '35.862');
    okFd.append('lng', '139.962');
    const okRes = await app.request(`/api/districts/${district.id}/spots`, {
      method: 'POST',
      body: okFd,
    });
    expect(okRes.status).toBe(201);
    const created = ((await okRes.json()) as { spot: SpotItem }).spot;
    expect(created.url).toBe('https://example.com/shop');

    // URL 更新
    const updFd = new FormData();
    updFd.append('name', '公式ページあり店');
    updFd.append('url', 'http://example.com/updated');
    const updRes = await app.request(`/api/spots/${created.id}`, {
      method: 'PUT',
      body: updFd,
    });
    expect(updRes.status).toBe(200);
    const updated = ((await updRes.json()) as { spot: SpotItem }).spot;
    expect(updated.url).toBe('http://example.com/updated');

    // GeoJSON エクスポートに properties.url が含まれる
    const geoRes = await app.request(`/api/projects/${project.id}/export/geojson`);
    const geo = (await geoRes.json()) as ExportFeatureCollection;
    const spotFeat = geo.features.find((f) => f.properties.featureType === 'spot');
    expect(spotFeat?.properties.url).toBe('http://example.com/updated');
  });

  it('市区町村単位プロジェクト作成・街区ポリゴンオンデマンド展開・逆ジオコーディング (#13)', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        loaUri: TEST_MUNICIPALITIES[0].loaUri,
        scope: 'municipality',
      }),
    });
    expect(createRes.status).toBe(201);
    const project = ((await createRes.json()) as { project: ProjectSummary }).project;
    expect(project.scope).toBe('municipality');

    const loaded = await waitForProjectReady(app, project.id);
    expect(loaded.scope).toBe('municipality');
    // 市区町村全体 1 ポリゴン（1レコード）のみ
    expect(loaded.districts).toHaveLength(1);
    const muniDistrict = loaded.districts[0];
    expect(muniDistrict.name).toBe('柏市');

    // 街歩き地図を開くと、丁目を持つ「あけぼの」は「あけぼの1丁目」、丁目がない「旭町」は「旭町」として展開される
    let detail: DistrictDetail | null = null;
    for (let i = 0; i < 40; i++) {
      const res = await app.request(`/api/districts/${muniDistrict.id}`);
      expect(res.status).toBe(200);
      detail = (await res.json()) as DistrictDetail;
      if (!detail.subpolygonsLoading && detail.subpolygons.length === 2) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(detail?.projectScope).toBe('municipality');
    expect(detail?.subpolygonsLoading).toBe(false);
    expect(detail?.subpolygons.map((s) => s.name).sort()).toEqual(['あけぼの1丁目', '旭町']);

    // 逆ジオコーディングで丁目まで返る（丁目がない町は町名まで返る）
    const rgRes = await app.request(
      `/api/reverse-geocode?lat=35.865&lng=139.965&projectId=${project.id}`
    );
    expect(rgRes.status).toBe(200);
    const rg = (await rgRes.json()) as ReverseGeocodeResult;
    expect(rg.source).toBe('polygon');
    expect(rg.address).toBe('千葉県柏市あけぼの1丁目');

    const rgAsahiRes = await app.request(
      `/api/reverse-geocode?lat=35.855&lng=139.955&projectId=${project.id}`
    );
    expect(rgAsahiRes.status).toBe(200);
    const rgAsahi = (await rgAsahiRes.json()) as ReverseGeocodeResult;
    expect(rgAsahi.source).toBe('polygon');
    expect(rgAsahi.address).toBe('千葉県柏市旭町');
  });

  it('既存プロジェクトでの街区単位 ⇔ 市区町村単位モード切替とデータ維持 (#17)', async () => {
    // 1. 街区単位でプロジェクト作成
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[0].loaUri, scope: 'district' }),
    });
    const project = ((await createRes.json()) as { project: ProjectSummary }).project;
    const loadedDist = await waitForProjectReady(app, project.id);
    const akebono = loadedDist.districts.find((d) => d.name === 'あけぼの')!;
    const asahi = loadedDist.districts.find((d) => d.name === '旭町')!;

    // あけぼのを selected にし、写真付き訪問地点を1件登録
    await app.request(`/api/districts/${akebono.id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'selected' }),
    });
    const fd1 = new FormData();
    fd1.append('name', 'あけぼの喫茶');
    fd1.append('lat', '35.865');
    fd1.append('lng', '139.965');
    fd1.append('photos', new File([Buffer.from('img-1')], 'kissa.jpg', { type: 'image/jpeg' }));
    const s1Res = await app.request(`/api/districts/${akebono.id}/spots`, { method: 'POST', body: fd1 });
    expect(s1Res.status).toBe(201);

    // 2. 市区町村単位モードへ切替
    const sw1 = await app.request(`/api/projects/${project.id}/scope`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'municipality' }),
    });
    expect(sw1.status).toBe(200);
    const loadedMuni = await waitForProjectReady(app, project.id);
    expect(loadedMuni.scope).toBe('municipality');
    expect(loadedMuni.districts).toHaveLength(1);
    expect(loadedMuni.districts[0].spotCount).toBe(1);
    expect(loadedMuni.districts[0].spots[0].name).toBe('あけぼの喫茶');

    // 街歩き地図でも写真付き訪問地点がそのまま見える
    const muniDetail = (await (
      await app.request(`/api/districts/${loadedMuni.districts[0].id}`)
    ).json()) as DistrictDetail;
    expect(muniDetail.spots).toHaveLength(1);
    expect(muniDetail.spots[0].photos).toHaveLength(1);

    // 市区町村単位モードで「旭町」座標に2件目の訪問地点を追加
    const fd2 = new FormData();
    fd2.append('name', '旭町パン屋');
    fd2.append('lat', '35.855');
    fd2.append('lng', '139.955');
    const s2Res = await app.request(`/api/districts/${loadedMuni.districts[0].id}/spots`, {
      method: 'POST',
      body: fd2,
    });
    expect(s2Res.status).toBe(201);

    // 3. 再び街区単位モードへ戻す -> あけぼのの selected と1件目維持、2件目が旭町へ自動再紐づけ
    const sw2 = await app.request(`/api/projects/${project.id}/scope`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'district' }),
    });
    expect(sw2.status).toBe(200);
    const sw2Body = (await sw2.json()) as { project: ProjectSummary };
    expect(sw2Body.project.loadStatus).toBe('ready');

    const backDist = (await (await app.request(`/api/projects/${project.id}`)).json()) as ProjectDetail;
    expect(backDist.scope).toBe('district');
    expect(backDist.spotCount).toBe(2);
    const backAkebono = backDist.districts.find((d) => d.id === akebono.id)!;
    const backAsahi = backDist.districts.find((d) => d.id === asahi.id)!;
    expect(backAkebono.status).toBe('selected');
    expect(backAkebono.spots.map((s) => s.name)).toEqual(['あけぼの喫茶']);
    expect(backAsahi.spots.map((s) => s.name)).toEqual(['旭町パン屋']);

    // 4. もう一度市区町村単位モードへ切替 -> キャッシュ済で即 ready & 2件とも維持
    const sw3 = await app.request(`/api/projects/${project.id}/scope`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'municipality' }),
    });
    expect(sw3.status).toBe(200);
    const sw3Body = (await sw3.json()) as { project: ProjectSummary };
    expect(sw3Body.project.loadStatus).toBe('ready');
    expect(sw3Body.project.spotCount).toBe(2);
  });

  it('旧スキーマの districts.scope なし DB から自動マイグレーションする (#17)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yahhoh-mig17-'));
    const legacyPath = path.join(tmpDir, 'legacy17.db');
    try {
      const legacy = new DatabaseSync(legacyPath);
      legacy.exec(`
        CREATE TABLE projects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          prefecture TEXT NOT NULL,
          municipality TEXT NOT NULL,
          loa_uri TEXT NOT NULL UNIQUE,
          scope TEXT NOT NULL DEFAULT 'district',
          load_status TEXT NOT NULL DEFAULT 'ready',
          load_total INTEGER NOT NULL DEFAULT 0,
          load_done INTEGER NOT NULL DEFAULT 0,
          load_error TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE districts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          full_name TEXT NOT NULL,
          loa_uri TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'unvisited',
          geojson TEXT NOT NULL,
          center_lat REAL NOT NULL,
          center_lng REAL NOT NULL,
          bbox TEXT NOT NULL,
          subpolygons_loaded INTEGER NOT NULL DEFAULT 0,
          dissolved INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(project_id, loa_uri)
        );
        INSERT INTO projects (id, name, prefecture, municipality, loa_uri, scope, load_status)
        VALUES (1, '千葉県柏市', '千葉県', '柏市', 'https://uedayou.net/loa/千葉県柏市', 'municipality', 'ready');
        INSERT INTO districts (id, project_id, name, full_name, loa_uri, status, geojson, center_lat, center_lng, bbox)
        VALUES (1, 1, '柏市', '千葉県柏市', 'https://uedayou.net/loa/千葉県柏市', 'unvisited', '{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,1],[0,0]]]}', 0.5, 0.5, '[0,0,1,1]');
      `);
      legacy.close();
      const migrated = createDatabase(legacyPath);
      const dRow = migrated.raw.prepare('SELECT scope FROM districts WHERE id = 1').get() as {
        scope: string;
      };
      expect(dRow.scope).toBe('municipality');
      migrated.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('プロジェクトのタグ作成・更新・正規化・バリデーション・削除時カスケード (#21)', async () => {
    // 作成時にトリム・空文字除外・重複排除が適用される
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        loaUri: TEST_MUNICIPALITIES[0].loaUri,
        tags: [' 東葛 ', '', '日帰り', '東葛', 'グルメ'],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = ((await createRes.json()) as { project: ProjectSummary }).project;
    expect(created.tags).toEqual(['東葛', '日帰り', 'グルメ']);

    // 一覧・詳細の両方に tags が含まれる
    const listRes = await app.request('/api/projects');
    const listBody = (await listRes.json()) as { items: ProjectSummary[] };
    expect(listBody.items[0].tags).toEqual(['東葛', '日帰り', 'グルメ']);

    const detailRes = await app.request(`/api/projects/${created.id}`);
    const detail = (await detailRes.json()) as ProjectDetail;
    expect(detail.tags).toEqual(['東葛', '日帰り', 'グルメ']);

    // PATCH /api/projects/:id/tags で更新
    const updRes = await app.request(`/api/projects/${created.id}/tags`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: ['再訪したい', ' 日帰り '] }),
    });
    expect(updRes.status).toBe(200);
    const updBody = (await updRes.json()) as { project: ProjectSummary };
    expect(updBody.project.tags).toEqual(['再訪したい', '日帰り']);

    // バリデーションエラー (非配列 / 30文字超過 / 21個)
    const badType = await app.request(`/api/projects/${created.id}/tags`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: '東葛' }),
    });
    expect(badType.status).toBe(400);

    const tooLong = await app.request(`/api/projects/${created.id}/tags`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: ['あ'.repeat(31)] }),
    });
    expect(tooLong.status).toBe(400);

    const tooMany = await app.request(`/api/projects/${created.id}/tags`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: Array.from({ length: 21 }, (_, i) => `tag${i}`) }),
    });
    expect(tooMany.status).toBe(400);

    // 存在しない ID -> 404
    const notFound = await app.request('/api/projects/99999/tags', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: ['test'] }),
    });
    expect(notFound.status).toBe(404);

    // 空配列で全解除
    const clearRes = await app.request(`/api/projects/${created.id}/tags`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: [] }),
    });
    expect(clearRes.status).toBe(200);
    const clearBody = (await clearRes.json()) as { project: ProjectSummary };
    expect(clearBody.project.tags).toEqual([]);

    // 再設定後にプロジェクト削除すると project_tags もカスケード削除される
    await app.request(`/api/projects/${created.id}/tags`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: ['削除確認'] }),
    });
    const beforeDel = db.raw
      .prepare('SELECT COUNT(*) AS cnt FROM project_tags WHERE project_id = ?')
      .get(created.id) as { cnt: number };
    expect(Number(beforeDel.cnt)).toBe(1);

    await app.request(`/api/projects/${created.id}`, { method: 'DELETE' });
    const afterDel = db.raw
      .prepare('SELECT COUNT(*) AS cnt FROM project_tags WHERE project_id = ?')
      .get(created.id) as { cnt: number };
    expect(Number(afterDel.cnt)).toBe(0);
  });

  it('旧スキーマの project_tags なし DB でも自動作成され tags: [] で取得できる (#21)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yahhoh-mig21-'));
    const legacyPath = path.join(tmpDir, 'legacy21.db');
    try {
      const legacy = new DatabaseSync(legacyPath);
      legacy.exec(`
        CREATE TABLE projects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          prefecture TEXT NOT NULL,
          municipality TEXT NOT NULL,
          loa_uri TEXT NOT NULL UNIQUE,
          scope TEXT NOT NULL DEFAULT 'district',
          load_status TEXT NOT NULL DEFAULT 'ready',
          load_total INTEGER NOT NULL DEFAULT 0,
          load_done INTEGER NOT NULL DEFAULT 0,
          load_error TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO projects (id, name, prefecture, municipality, loa_uri, scope, load_status)
        VALUES (1, '千葉県柏市', '千葉県', '柏市', 'https://uedayou.net/loa/千葉県柏市', 'district', 'ready');
      `);
      legacy.close();

      const migrated = createDatabase(legacyPath);
      const testApp = createApp({
        db: migrated.raw,
        municipalities: TEST_MUNICIPALITIES,
        uploadsDir,
        loaFetcher: mockLoaFetcher,
      });
      const res = await testApp.request('/api/projects');
      expect(res.status).toBe(200);
      const body = (await res.json()) as { items: ProjectSummary[] };
      expect(body.items).toHaveLength(1);
      expect(body.items[0].tags).toEqual([]);
      migrated.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('プロジェクト別のピン色・ラベル管理・色付き訪問地点・GeoJSON/PDF反映・色削除時リセット (#22)', async () => {
    const createRes = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[0].loaUri }),
    });
    const project = ((await createRes.json()) as { project: ProjectSummary }).project;
    const loaded = await waitForProjectReady(app, project.id);
    const district = loaded.districts[0];

    // デフォルト5色（赤・青・緑・黄・紫）が自動生成される
    expect(loaded.spotColors).toHaveLength(5);
    expect(loaded.spotColors.map((c) => c.color)).toEqual([
      '#ef4444',
      '#3b82f6',
      '#22c55e',
      '#eab308',
      '#a855f7',
    ]);

    // ラベル設定＋色変更＋6色目追加
    const updateColorsRes = await app.request(`/api/projects/${project.id}/spot-colors`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        colors: [
          { id: loaded.spotColors[0].id, color: '#ef4444', label: 'グルメ' },
          { id: loaded.spotColors[1].id, color: '#2563eb', label: '観光' },
          { id: loaded.spotColors[2].id, color: '#22c55e', label: '' },
          { id: loaded.spotColors[3].id, color: '#eab308', label: '' },
          { id: loaded.spotColors[4].id, color: '#a855f7', label: '' },
          { color: '#ec4899', label: 'カフェ' },
        ],
      }),
    });
    expect(updateColorsRes.status).toBe(200);
    const updatedColors = ((await updateColorsRes.json()) as { items: ProjectDetail['spotColors'] }).items;
    expect(updatedColors).toHaveLength(6);
    expect(updatedColors[0].label).toBe('グルメ');
    expect(updatedColors[1].color).toBe('#2563eb');
    expect(updatedColors[5]).toMatchObject({ color: '#ec4899', label: 'カフェ' });

    // バリデーションエラー（0色 / 不正カラー / ラベル31文字）
    const emptyErr = await app.request(`/api/projects/${project.id}/spot-colors`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ colors: [] }),
    });
    expect(emptyErr.status).toBe(400);

    const hexErr = await app.request(`/api/projects/${project.id}/spot-colors`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ colors: [{ color: 'red', label: '' }] }),
    });
    expect(hexErr.status).toBe(400);

    const labelErr = await app.request(`/api/projects/${project.id}/spot-colors`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ colors: [{ color: '#ef4444', label: 'あ'.repeat(31) }] }),
    });
    expect(labelErr.status).toBe(400);

    // 色付き訪問地点を登録
    const gourmetColor = updatedColors[0];
    const cafeColor = updatedColors[5];
    const fd1 = new FormData();
    fd1.append('name', 'ラーメン店');
    fd1.append('lat', '35.862');
    fd1.append('lng', '139.962');
    fd1.append('colorId', String(gourmetColor.id));
    const s1Res = await app.request(`/api/districts/${district.id}/spots`, {
      method: 'POST',
      body: fd1,
    });
    expect(s1Res.status).toBe(201);
    const s1 = ((await s1Res.json()) as { spot: SpotItem }).spot;
    expect(s1.colorId).toBe(gourmetColor.id);
    expect(s1.color).toBe('#ef4444');
    expect(s1.colorLabel).toBe('グルメ');

    // 色未設定の既存相当スポット（colorId: null）
    const fd2 = new FormData();
    fd2.append('name', '公園');
    fd2.append('lat', '35.864');
    fd2.append('lng', '139.964');
    const s2Res = await app.request(`/api/districts/${district.id}/spots`, {
      method: 'POST',
      body: fd2,
    });
    expect(s2Res.status).toBe(201);
    const s2 = ((await s2Res.json()) as { spot: SpotItem }).spot;
    expect(s2.colorId).toBeNull();
    expect(s2.color).toBeNull();
    expect(s2.colorLabel).toBe('');

    // 別プロジェクトの色IDは拒否される
    const createOther = await app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loaUri: TEST_MUNICIPALITIES[2].loaUri }),
    });
    const otherProj = ((await createOther.json()) as { project: ProjectSummary }).project;
    const otherLoaded = await waitForProjectReady(app, otherProj.id);
    const badColorFd = new FormData();
    badColorFd.append('name', '不正色スポット');
    badColorFd.append('lat', '35.863');
    badColorFd.append('lng', '139.963');
    badColorFd.append('colorId', String(otherLoaded.spotColors[0].id));
    const badColorRes = await app.request(`/api/districts/${district.id}/spots`, {
      method: 'POST',
      body: badColorFd,
    });
    expect(badColorRes.status).toBe(400);

    // 街区詳細・プロジェクト詳細・GeoJSON に色が反映される
    const distDetail = (await (await app.request(`/api/districts/${district.id}`)).json()) as DistrictDetail;
    expect(distDetail.spots.find((s) => s.id === s1.id)?.color).toBe('#ef4444');
    expect(distDetail.spots.find((s) => s.id === s1.id)?.colorLabel).toBe('グルメ');

    const projDetail = (await (await app.request(`/api/projects/${project.id}`)).json()) as ProjectDetail;
    const pin1 = projDetail.districts
      .flatMap((d) => d.spots)
      .find((p) => p.id === s1.id);
    expect(pin1).toMatchObject({ colorId: gourmetColor.id, color: '#ef4444', colorLabel: 'グルメ' });

    const geo = (await (await app.request(`/api/projects/${project.id}/export/geojson`)).json()) as ExportFeatureCollection;
    const geoSpot1 = geo.features.find((f) => f.id === `spot-${s1.id}`);
    expect(geoSpot1?.properties.color).toBe('#ef4444');
    expect(geoSpot1?.properties.colorLabel).toBe('グルメ');

    // PDF 出力も色付きピンで成功する
    const pdfRes = await app.request(
      `/api/projects/${project.id}/export/pdf?paperSize=A4&orientation=auto&grid=1x1&includeIndex=false`
    );
    expect(pdfRes.status).toBe(200);
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    expect(pdfBuf.subarray(0, 5).toString()).toBe('%PDF-');

    // PUT /api/spots/:id で色を変更（colorId 未送信なら維持、指定なら変更）
    const keepFd = new FormData();
    keepFd.append('name', 'ラーメン店本店');
    const keepRes = await app.request(`/api/spots/${s1.id}`, { method: 'PUT', body: keepFd });
    expect(((await keepRes.json()) as { spot: SpotItem }).spot.colorId).toBe(gourmetColor.id);

    const chgFd = new FormData();
    chgFd.append('name', 'ラーメン店本店');
    chgFd.append('colorId', String(cafeColor.id));
    const chgRes = await app.request(`/api/spots/${s1.id}`, { method: 'PUT', body: chgFd });
    expect(((await chgRes.json()) as { spot: SpotItem }).spot).toMatchObject({
      colorId: cafeColor.id,
      color: '#ec4899',
      colorLabel: 'カフェ',
    });

    // 使用中の色（カフェ）を削除すると、スポットの color_id は NULL に戻る
    const delColorRes = await app.request(`/api/projects/${project.id}/spot-colors`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        colors: updatedColors.slice(0, 5).map(({ id, color, label }) => ({ id, color, label })),
      }),
    });
    expect(delColorRes.status).toBe(200);

    const afterDelDist = (await (await app.request(`/api/districts/${district.id}`)).json()) as DistrictDetail;
    const afterS1 = afterDelDist.spots.find((s) => s.id === s1.id)!;
    expect(afterS1.colorId).toBeNull();
    expect(afterS1.color).toBeNull();
    expect(afterS1.colorLabel).toBe('');
  });

  it('旧スキーマの color_id / project_spot_colors なし DB から自動マイグレーションする (#22)', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'yahhoh-mig22-'));
    const legacyPath = path.join(tmpDir, 'legacy22.db');
    try {
      const legacy = new DatabaseSync(legacyPath);
      legacy.exec(`
        CREATE TABLE projects (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          prefecture TEXT NOT NULL,
          municipality TEXT NOT NULL,
          loa_uri TEXT NOT NULL UNIQUE,
          scope TEXT NOT NULL DEFAULT 'district',
          load_status TEXT NOT NULL DEFAULT 'ready',
          load_total INTEGER NOT NULL DEFAULT 0,
          load_done INTEGER NOT NULL DEFAULT 0,
          load_error TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE districts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          full_name TEXT NOT NULL,
          loa_uri TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'selected',
          geojson TEXT NOT NULL,
          center_lat REAL NOT NULL,
          center_lng REAL NOT NULL,
          bbox TEXT NOT NULL,
          scope TEXT NOT NULL DEFAULT 'district',
          subpolygons_loaded INTEGER NOT NULL DEFAULT 1,
          dissolved INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(project_id, loa_uri)
        );
        CREATE TABLE spots (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          district_id INTEGER NOT NULL,
          project_id INTEGER NOT NULL,
          name TEXT NOT NULL,
          address TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          url TEXT NOT NULL DEFAULT '',
          comment TEXT NOT NULL DEFAULT '',
          lat REAL NOT NULL,
          lng REAL NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO projects (id, name, prefecture, municipality, loa_uri, scope, load_status)
        VALUES (1, '千葉県柏市', '千葉県', '柏市', 'https://uedayou.net/loa/千葉県柏市', 'district', 'ready');
        INSERT INTO districts (id, project_id, name, full_name, loa_uri, status, geojson, center_lat, center_lng, bbox)
        VALUES (1, 1, 'あけぼの', '千葉県柏市あけぼの', 'https://uedayou.net/loa/千葉県柏市あけぼの', 'selected', '{"type":"Polygon","coordinates":[[[139.96,35.86],[139.97,35.86],[139.97,35.87],[139.96,35.87],[139.96,35.86]]]}', 35.865, 139.965, '[139.96,35.86,139.97,35.87]');
        INSERT INTO spots (id, district_id, project_id, name, lat, lng)
        VALUES (1, 1, 1, '既存ピン', 35.865, 139.965);
      `);
      legacy.close();

      const migrated = createDatabase(legacyPath);
      const testApp = createApp({
        db: migrated.raw,
        municipalities: TEST_MUNICIPALITIES,
        uploadsDir,
        loaFetcher: mockLoaFetcher,
      });
      const res = await testApp.request('/api/districts/1');
      expect(res.status).toBe(200);
      const detail = (await res.json()) as DistrictDetail;
      expect(detail.spotColors).toHaveLength(5);
      expect(detail.spots[0]).toMatchObject({
        name: '既存ピン',
        colorId: null,
        color: null,
        colorLabel: '',
      });
      migrated.close();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
