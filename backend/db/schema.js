const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");

const DB_DIR = path.join(__dirname, "..", "data");
if (!fs.existsSync(DB_DIR)) fs.mkdirSync(DB_DIR, { recursive: true });

const db = new Database(path.join(DB_DIR, "shortforge.db"));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS users (
    id          TEXT PRIMARY KEY,
    email       TEXT UNIQUE NOT NULL,
    name        TEXT NOT NULL,
    password    TEXT NOT NULL,
    avatar      TEXT,
    created_at  TEXT DEFAULT (datetime('now')),
    updated_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS social_accounts (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform     TEXT NOT NULL,  -- youtube | tiktok | instagram
    platform_id  TEXT NOT NULL,
    handle       TEXT,
    access_token  TEXT,
    refresh_token TEXT,
    expires_at    TEXT,
    created_at    TEXT DEFAULT (datetime('now')),
    UNIQUE(user_id, platform)
  );

  CREATE TABLE IF NOT EXISTS projects (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    idea        TEXT,
    style       TEXT,
    size        TEXT DEFAULT 'shorts',
    status      TEXT DEFAULT 'draft',  -- draft | generating | ready | published
    script      TEXT,   -- JSON
    storyboard  TEXT,   -- JSON
    captions    TEXT,   -- JSON
    hashtags    TEXT,   -- JSON
    narration   TEXT,
    voiceover_url TEXT,
    final_video_url TEXT,
    thumbnail_url TEXT,
    created_at  TEXT DEFAULT (datetime('now')),
    updated_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS clips (
    id          TEXT PRIMARY KEY,
    project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    scene_index INTEGER NOT NULL,
    runway_task_id TEXT,
    status      TEXT DEFAULT 'pending',  -- pending | running | succeeded | failed
    progress    REAL DEFAULT 0,
    video_url   TEXT,
    prompt      TEXT,
    error       TEXT,
    created_at  TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS publish_jobs (
    id          TEXT PRIMARY KEY,
    project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL,
    platform    TEXT NOT NULL,
    status      TEXT DEFAULT 'pending',  -- pending | success | failed
    platform_video_id TEXT,
    error       TEXT,
    scheduled_at TEXT,
    published_at TEXT,
    created_at  TEXT DEFAULT (datetime('now'))
  );
`);

module.exports = db;
