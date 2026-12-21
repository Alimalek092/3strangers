-- =============================================================================
-- 3strangers Relational SQL Schema
-- Compatible with SQLite 3 (Node 24 `node:sqlite`) and easily adaptable to
-- PostgreSQL / Cloudflare D1.
--
-- PRIVACY CONTRACT:
--   Live chat message bodies are NOT persisted. `messages` is included purely
--   as an optional metadata schema reference for teams that opt into safety
--   auditing or analytics — by default, `server.js` keeps messages strictly
--   ephemeral in memory and writes only non-PII room/game aggregates.
-- =============================================================================

PRAGMA foreign_keys = ON;

-- 1. Active & historical room slots (capped at 3 participants)
CREATE TABLE IF NOT EXISTS rooms (
  id           TEXT PRIMARY KEY,
  max_players  INTEGER NOT NULL DEFAULT 3 CHECK (max_players BETWEEN 2 AND 3),
  mode         TEXT NOT NULL DEFAULT 'live' CHECK (mode IN ('live', 'demo')),
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'full', 'ended')),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_rooms_status ON rooms (status, created_at);

-- 2. Ephemeral room seat assignments (no emails, no accounts, no IP storage)
CREATE TABLE IF NOT EXISTS room_members (
  id            TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  country_code  TEXT NOT NULL,
  country_name  TEXT NOT NULL,
  handle        TEXT NOT NULL,
  is_bot        INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0, 1)),
  joined_at     TEXT NOT NULL DEFAULT (datetime('now')),
  left_at       TEXT
);

CREATE INDEX IF NOT EXISTS idx_room_members_room ON room_members (room_id);

-- 3. Reference table: Optional message metadata (NOT written in zero-history mode)
CREATE TABLE IF NOT EXISTS message_audit_meta (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id      TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  member_id    TEXT NOT NULL REFERENCES room_members(id) ON DELETE CASCADE,
  char_length  INTEGER NOT NULL CHECK (char_length BETWEEN 1 AND 1000),
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 4. Curated country pool used for random shuffled chat identities
CREATE TABLE IF NOT EXISTS country_pool (
  code         TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  accent_hex   TEXT NOT NULL DEFAULT '#f6c445',
  region       TEXT NOT NULL,
  active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

-- 5. Prompt bank for Typing Race & Emoji Charades
CREATE TABLE IF NOT EXISTS prompt_bank (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  game_type    TEXT NOT NULL CHECK (game_type IN ('race', 'charades')),
  category     TEXT NOT NULL,
  text         TEXT NOT NULL UNIQUE,
  difficulty   TEXT NOT NULL DEFAULT 'normal' CHECK (difficulty IN ('easy', 'normal', 'hard')),
  emoji_hint   TEXT,
  active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_prompt_bank_type ON prompt_bank (game_type, active);

-- 6. In-room mini-game sessions (aggregate stats only)
CREATE TABLE IF NOT EXISTS game_sessions (
  id            TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  game_type     TEXT NOT NULL CHECK (game_type IN ('ttt', 'rps', 'race', 'charades')),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('waiting', 'active', 'finished', 'abandoned')),
  round_num     INTEGER NOT NULL DEFAULT 1,
  winner_handle TEXT,
  started_at    TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_game_sessions_room ON game_sessions (room_id);

-- 7. Per-player scores inside a game session
CREATE TABLE IF NOT EXISTS game_scores (
  session_id    TEXT NOT NULL REFERENCES game_sessions(id) ON DELETE CASCADE,
  member_id     TEXT NOT NULL REFERENCES room_members(id) ON DELETE CASCADE,
  score         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, member_id)
);

-- 8. Direct sponsor slots (no ad networks, no third-party trackers)
CREATE TABLE IF NOT EXISTS sponsor_slots (
  slot_key       TEXT PRIMARY KEY,
  tier_name      TEXT NOT NULL,
  size_class     TEXT NOT NULL CHECK (size_class IN ('featured', 'full', 'half')),
  price_usd_week INTEGER NOT NULL,
  is_booked      INTEGER NOT NULL DEFAULT 0 CHECK (is_booked IN (0, 1)),
  brand_name     TEXT,
  headline       TEXT,
  description    TEXT,
  cta_label      TEXT,
  cta_url        TEXT,
  social_label   TEXT,
  social_url     TEXT,
  icon_label     TEXT,
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);

-- 9. Anonymous safety & moderation reports (no full chat dump required)
CREATE TABLE IF NOT EXISTS moderation_reports (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id          TEXT,
  reporter_handle  TEXT NOT NULL,
  target_handle    TEXT,
  reason           TEXT NOT NULL CHECK (length(reason) BETWEEN 2 AND 300),
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 10. Daily non-PII aggregate counters
CREATE TABLE IF NOT EXISTS app_metrics_daily (
  day               TEXT PRIMARY KEY,
  rooms_matched     INTEGER NOT NULL DEFAULT 0,
  messages_sent     INTEGER NOT NULL DEFAULT 0,
  games_played      INTEGER NOT NULL DEFAULT 0,
  reports_received  INTEGER NOT NULL DEFAULT 0,
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
