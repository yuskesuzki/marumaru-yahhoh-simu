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
      scope TEXT NOT NULL DEFAULT 'district',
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
      scope TEXT NOT NULL DEFAULT 'district',
      subpolygons_loaded INTEGER NOT NULL DEFAULT 0,
      dissolved INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(project_id, loa_uri)
    );

    CREATE INDEX IF NOT EXISTS idx_districts_project_id ON districts(project_id);

    CREATE TABLE IF NOT EXISTS district_subpolygons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      district_id INTEGER NOT NULL REFERENCES districts(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      full_name TEXT NOT NULL,
      loa_uri TEXT NOT NULL,
      geojson TEXT NOT NULL,
      center_lat REAL NOT NULL,
      center_lng REAL NOT NULL,
      bbox TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(district_id, loa_uri)
    );

    CREATE INDEX IF NOT EXISTS idx_district_subpolygons_district_id ON district_subpolygons(district_id);
    CREATE INDEX IF NOT EXISTS idx_district_subpolygons_project_id ON district_subpolygons(project_id);

    CREATE TABLE IF NOT EXISTS loa_subpolygon_cache (
      loa_uri TEXT PRIMARY KEY,
      parent_loa_uri TEXT NOT NULL,
      name TEXT NOT NULL,
      full_name TEXT NOT NULL,
      geojson TEXT NOT NULL,
      center_lat REAL NOT NULL,
      center_lng REAL NOT NULL,
      bbox TEXT NOT NULL,
      fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_loa_subpolygon_cache_parent ON loa_subpolygon_cache(parent_loa_uri);

    CREATE TABLE IF NOT EXISTS loa_subpolygon_parent_done (
      parent_loa_uri TEXT PRIMARY KEY,
      child_count INTEGER NOT NULL DEFAULT 0,
      fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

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

    CREATE TABLE IF NOT EXISTS project_spot_colors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      color TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_project_spot_colors_project_id
      ON project_spot_colors(project_id, sort_order, id);

    CREATE TABLE IF NOT EXISTS spots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      district_id INTEGER NOT NULL REFERENCES districts(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      comment TEXT NOT NULL DEFAULT '',
      lat REAL NOT NULL,
      lng REAL NOT NULL,
      color_id INTEGER REFERENCES project_spot_colors(id) ON DELETE SET NULL,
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

    CREATE TABLE IF NOT EXISTS project_tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      tag TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(project_id, tag)
    );

    CREATE INDEX IF NOT EXISTS idx_project_tags_project_id ON project_tags(project_id);
    CREATE INDEX IF NOT EXISTS idx_project_tags_tag ON project_tags(tag);
  `);

  // 既存DB向けマイグレーション: projects テーブルに scope カラムを追加
  const projectColumns = db.prepare('PRAGMA table_info(projects)').all() as unknown as Array<{ name: string }>;
  const existingProjectCols = new Set(projectColumns.map((col) => col.name));
  if (!existingProjectCols.has('scope')) {
    db.exec("ALTER TABLE projects ADD COLUMN scope TEXT NOT NULL DEFAULT 'district';");
  }

  // 既存DB向けマイグレーション: spots テーブルに address / phone / url カラムを追加
  const spotColumns = db.prepare('PRAGMA table_info(spots)').all() as unknown as Array<{ name: string }>;
  const existingColumnNames = new Set(spotColumns.map((col) => col.name));
  if (!existingColumnNames.has('address')) {
    db.exec("ALTER TABLE spots ADD COLUMN address TEXT NOT NULL DEFAULT '';");
  }
  if (!existingColumnNames.has('phone')) {
    db.exec("ALTER TABLE spots ADD COLUMN phone TEXT NOT NULL DEFAULT '';");
  }
  if (!existingColumnNames.has('url')) {
    db.exec("ALTER TABLE spots ADD COLUMN url TEXT NOT NULL DEFAULT '';");
  }
  if (!existingColumnNames.has('color_id')) {
    db.exec(
      'ALTER TABLE spots ADD COLUMN color_id INTEGER REFERENCES project_spot_colors(id) ON DELETE SET NULL;'
    );
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_spots_color_id ON spots(color_id);');

  // 既存DB向けマイグレーション: districts テーブルに subpolygons_loaded / dissolved / scope カラムを追加
  const districtColumns = db.prepare('PRAGMA table_info(districts)').all() as unknown as Array<{ name: string }>;
  const existingDistrictCols = new Set(districtColumns.map((col) => col.name));
  if (!existingDistrictCols.has('subpolygons_loaded')) {
    db.exec('ALTER TABLE districts ADD COLUMN subpolygons_loaded INTEGER NOT NULL DEFAULT 0;');
  }
  if (!existingDistrictCols.has('dissolved')) {
    db.exec('ALTER TABLE districts ADD COLUMN dissolved INTEGER NOT NULL DEFAULT 0;');
  }
  if (!existingDistrictCols.has('scope')) {
    db.exec("ALTER TABLE districts ADD COLUMN scope TEXT NOT NULL DEFAULT 'district';");
    db.exec(`
      UPDATE districts
      SET scope = 'municipality'
      WHERE EXISTS (
        SELECT 1 FROM projects p
        WHERE p.id = districts.project_id
          AND p.scope = 'municipality'
          AND p.loa_uri = districts.loa_uri
      );
    `);
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_districts_project_scope ON districts(project_id, scope);');

  return {
    raw: db,
    close() {
      db.close();
    },
  };
}
