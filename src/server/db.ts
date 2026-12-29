import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface AppDatabase {
  raw: DatabaseSync;
  close(): void;
}

export function createDatabase(dbPath: string): AppDatabase {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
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

    CREATE TABLE IF NOT EXISTS districts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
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

    CREATE INDEX IF NOT EXISTS idx_districts_project_id ON districts(project_id);

    CREATE TABLE IF NOT EXISTS loa_cache (
      loa_uri TEXT PRIMARY KEY,
      municipality_uri TEXT NOT NULL,
      town_name TEXT NOT NULL,
      full_name TEXT NOT NULL,
      geojson TEXT NOT NULL,
      center_lat REAL NOT NULL,
      center_lng REAL NOT NULL,
      bbox TEXT NOT NULL,
      fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_loa_cache_municipality_uri ON loa_cache(municipality_uri);

    CREATE TABLE IF NOT EXISTS spots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      district_id INTEGER NOT NULL REFERENCES districts(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      comment TEXT NOT NULL DEFAULT '',
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_spots_district_id ON spots(district_id);
    CREATE INDEX IF NOT EXISTS idx_spots_project_id ON spots(project_id);

    CREATE TABLE IF NOT EXISTS spot_photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      spot_id INTEGER NOT NULL REFERENCES spots(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      original_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_spot_photos_spot_id ON spot_photos(spot_id);
  `);

  // 既存DB向けマイグレーション: spots テーブルに address / phone カラムを追加
  const spotColumns = db.prepare('PRAGMA table_info(spots)').all() as unknown as Array<{ name: string }>;
  const existingColumnNames = new Set(spotColumns.map((col) => col.name));
  if (!existingColumnNames.has('address')) {
    db.exec("ALTER TABLE spots ADD COLUMN address TEXT NOT NULL DEFAULT '';");
  }
  if (!existingColumnNames.has('phone')) {
    db.exec("ALTER TABLE spots ADD COLUMN phone TEXT NOT NULL DEFAULT '';");
  }

  return {
    raw: db,
    close() {
      db.close();
    },
  };
}
