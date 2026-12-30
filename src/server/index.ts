import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import type { MunicipalityMaster } from '../shared/types.js';
import { createApp } from './app.js';
import { createDatabase } from './db.js';
import {
  loadProjectDistricts,
  loadProjectMunicipalityPolygon,
} from './loa.js';
import type { ProjectScope } from '../shared/types.js';

const PORT = Number(process.env.PORT ?? (process.env.NODE_ENV === 'production' ? 3000 : 3001));
const ROOT_DIR = process.cwd();
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_PATH = process.env.DB_PATH ?? path.join(DATA_DIR, 'app.db');
const UPLOADS_DIR = process.env.UPLOADS_DIR ?? path.join(DATA_DIR, 'uploads');
const MUNICIPALITIES_PATH = path.join(DATA_DIR, 'municipalities.json');
const STATIC_DIR = path.join(ROOT_DIR, 'dist/client');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

if (!fs.existsSync(MUNICIPALITIES_PATH)) {
  console.error(
    `[server] ${MUNICIPALITIES_PATH} が見つかりません。先に npm run fetch:municipalities を実行してください。`
  );
  process.exit(1);
}

const municipalities = JSON.parse(
  fs.readFileSync(MUNICIPALITIES_PATH, 'utf8')
) as MunicipalityMaster[];

const db = createDatabase(DB_PATH);

// 前回異常終了時に loading のまま残ったプロジェクトがあれば再開する
const stuckProjects = db.raw
  .prepare("SELECT id, name, municipality, loa_uri, scope FROM projects WHERE load_status = 'loading'")
  .all() as unknown as Array<{
  id: number;
  name: string;
  municipality: string;
  loa_uri: string;
  scope: ProjectScope;
}>;

for (const p of stuckProjects) {
  console.log(`[server] 未完了プロジェクトの取得を再開します: ${p.name} (#${p.id})`);
  if (p.scope === 'municipality') {
    void loadProjectMunicipalityPolygon(db.raw, p.id, p.loa_uri, p.municipality, p.name);
  } else {
    void loadProjectDistricts(db.raw, p.id, p.loa_uri, p.name);
  }
}

const hasStaticBuild = fs.existsSync(path.join(STATIC_DIR, 'index.html'));
const app = createApp({
  db: db.raw,
  municipalities,
  uploadsDir: UPLOADS_DIR,
  staticDir: hasStaticBuild ? STATIC_DIR : undefined,
});

serve(
  {
    fetch: app.fetch,
    port: PORT,
    hostname: '0.0.0.0',
  },
  (info) => {
    console.log(
      `[server] ◯◯ヤッホー！APIサーバー起動: http://localhost:${info.port} (市区町村マスター: ${municipalities.length}件, 静的配信: ${hasStaticBuild ? 'ON' : 'OFF'})`
    );
  }
);

process.on('SIGINT', () => {
  db.close();
  process.exit(0);
});
process.on('SIGTERM', () => {
  db.close();
  process.exit(0);
});
