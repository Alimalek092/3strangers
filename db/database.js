import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT_DIR, "data");
const DB_PATH = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : path.join(DATA_DIR, "3strangers.sqlite");
const SCHEMA_PATH = path.join(__dirname, "schema.sql");
const SEED_PATH = path.join(__dirname, "seed.sql");

let dbInstance = null;

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

export function initDb({ forceReseed = false } = {}) {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  if (!dbInstance) {
    dbInstance = new DatabaseSync(DB_PATH);
    dbInstance.exec("PRAGMA journal_mode = WAL;");
    dbInstance.exec("PRAGMA foreign_keys = ON;");
  }

  const schemaSql = fs.readFileSync(SCHEMA_PATH, "utf8");
  dbInstance.exec(schemaSql);

  const countRow = dbInstance.prepare("SELECT COUNT(*) AS count FROM country_pool").get();
  if (forceReseed || !countRow || countRow.count === 0) {
    const seedSql = fs.readFileSync(SEED_PATH, "utf8");
    dbInstance.exec(seedSql);
  }

  // Auto-refresh legacy 3-player constraint / sponsor branding on existing SQLite DBs
  const roomTableSql = dbInstance
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'rooms'")
    .get();
  if (roomTableSql && roomTableSql.sql && roomTableSql.sql.includes("BETWEEN 2 AND 3")) {
    dbInstance.exec("PRAGMA foreign_keys = OFF;");
    dbInstance.exec("DROP TABLE IF EXISTS game_scores; DROP TABLE IF EXISTS game_sessions; DROP TABLE IF EXISTS message_audit_meta; DROP TABLE IF EXISTS room_members; DROP TABLE IF EXISTS rooms;");
    dbInstance.exec(schemaSql);
    dbInstance.exec("PRAGMA foreign_keys = ON;");
  }
  dbInstance.prepare("UPDATE sponsor_slots SET brand_name = '6strangers Spotlight', headline = 'Put your brand in front of live 6-person rooms.', description = 'Direct weekly placement with zero ad networks and zero trackers. Reach groups hanging out, chatting, and playing mini-games in real time.', icon_label = '6S' WHERE slot_key = 'featured' AND icon_label = '3S'").run();

  // Ensure today's daily metrics row exists
  dbInstance
    .prepare(
      `INSERT OR IGNORE INTO app_metrics_daily (day, rooms_matched, messages_sent, games_played, reports_received)
       VALUES (?, 0, 0, 0, 0)`
    )
    .run(todayKey());

  return dbInstance;
}

export function getDb() {
  return dbInstance || initDb();
}

export function getActiveCountries() {
  const db = getDb();
  return db
    .prepare("SELECT code, name, accent_hex AS accentHex, region FROM country_pool WHERE active = 1 ORDER BY name ASC")
    .all();
}

export function getRandomPrompts(gameType, limit = 10) {
  const db = getDb();
  return db
    .prepare(
      `SELECT id, game_type AS gameType, category, text, difficulty, emoji_hint AS emojiHint
       FROM prompt_bank
       WHERE game_type = ? AND active = 1
       ORDER BY RANDOM()
       LIMIT ?`
    )
    .all(gameType, limit);
}

export function getSponsorSlots() {
  const db = getDb();
  return db
    .prepare(
      `SELECT slot_key AS slotKey, tier_name AS tierName, size_class AS sizeClass,
              price_usd_week AS priceUsdWeek, is_booked AS isBooked,
              brand_name AS brandName, headline, description,
              cta_label AS ctaLabel, cta_url AS ctaUrl,
              social_label AS socialLabel, social_url AS socialUrl,
              icon_label AS iconLabel
       FROM sponsor_slots
       WHERE active = 1
       ORDER BY CASE slot_key
         WHEN 'featured' THEN 1
         WHEN 'middle' THEN 2
         WHEN 'small1' THEN 3
         WHEN 'small2' THEN 4
         ELSE 5
       END`
    )
    .all();
}

export function recordRoomCreated(roomId, mode = "live") {
  const db = getDb();
  db.prepare("INSERT OR IGNORE INTO rooms (id, max_players, mode, status) VALUES (?, 6, ?, 'open')").run(
    roomId,
    mode
  );
  incrementMetric("rooms_matched", 1);
}

export function recordRoomStatus(roomId, status) {
  const db = getDb();
  if (status === "ended") {
    db.prepare("UPDATE rooms SET status = 'ended', ended_at = datetime('now') WHERE id = ?").run(roomId);
  } else {
    db.prepare("UPDATE rooms SET status = ? WHERE id = ?").run(status, roomId);
  }
}

export function recordMemberJoin({ id, roomId, code, name, handle, isBot }) {
  const db = getDb();
  db.prepare(
    `INSERT OR IGNORE INTO room_members (id, room_id, country_code, country_name, handle, is_bot)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(id, roomId, code, name, handle, isBot ? 1 : 0);
}

export function recordMemberLeave(memberId) {
  const db = getDb();
  db.prepare("UPDATE room_members SET left_at = datetime('now') WHERE id = ?").run(memberId);
}

export function recordGameSessionStart({ id, roomId, gameType }) {
  const db = getDb();
  db.prepare(
    `INSERT OR IGNORE INTO game_sessions (id, room_id, game_type, status, round_num)
     VALUES (?, ?, ?, 'active', 1)`
  ).run(id, roomId, gameType);
  incrementMetric("games_played", 1);
}

export function recordGameSessionFinish({ id, status, roundNum, winnerHandle, scores = [] }) {
  const db = getDb();
  db.prepare(
    `UPDATE game_sessions
     SET status = ?, round_num = ?, winner_handle = ?, ended_at = datetime('now')
     WHERE id = ?`
  ).run(status, roundNum, winnerHandle || null, id);

  const stmt = db.prepare(
    `INSERT INTO game_scores (session_id, member_id, score)
     VALUES (?, ?, ?)
     ON CONFLICT(session_id, member_id) DO UPDATE SET score = excluded.score`
  );
  for (const row of scores) {
    if (row.memberId) {
      stmt.run(id, row.memberId, Number(row.score) || 0);
    }
  }
}

export function incrementMetric(column, amount = 1) {
  const allowed = new Set(["rooms_matched", "messages_sent", "games_played", "reports_received"]);
  if (!allowed.has(column)) return;
  const db = getDb();
  const day = todayKey();
  db.prepare(
    `INSERT INTO app_metrics_daily (day, rooms_matched, messages_sent, games_played, reports_received)
     VALUES (?, 0, 0, 0, 0)
     ON CONFLICT(day) DO NOTHING`
  ).run(day);
  db.prepare(
    `UPDATE app_metrics_daily SET ${column} = ${column} + ?, updated_at = datetime('now') WHERE day = ?`
  ).run(amount, day);
}

export function recordReport({ roomId, reporterHandle, targetHandle, reason }) {
  const db = getDb();
  db.prepare(
    `INSERT INTO moderation_reports (room_id, reporter_handle, target_handle, reason)
     VALUES (?, ?, ?, ?)`
  ).run(roomId || null, reporterHandle, targetHandle || null, reason);
  incrementMetric("reports_received", 1);
}

export function getMetricsSummary() {
  const db = getDb();
  const today = db
    .prepare(
      `SELECT day, rooms_matched AS roomsMatched, messages_sent AS messagesSent,
              games_played AS gamesPlayed, reports_received AS reportsReceived
       FROM app_metrics_daily WHERE day = ?`
    )
    .get(todayKey());

  const totals = db
    .prepare(
      `SELECT
         COALESCE(SUM(rooms_matched), 0) AS roomsMatched,
         COALESCE(SUM(messages_sent), 0) AS messagesSent,
         COALESCE(SUM(games_played), 0) AS gamesPlayed,
         (SELECT COUNT(*) FROM country_pool WHERE active = 1) AS countryCount,
         (SELECT COUNT(*) FROM prompt_bank WHERE game_type = 'race' AND active = 1) AS racePromptCount,
         (SELECT COUNT(*) FROM prompt_bank WHERE game_type = 'charades' AND active = 1) AS charadesPromptCount
       FROM app_metrics_daily`
    )
    .get();

  return { today, totals };
}
