import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { databasePath } from "./env.ts";

export type Row = Record<string, unknown>;

const SCHEMA_VERSION = "2";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  prefs TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('customer','employee')),
  subject TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS retailers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT,
  provider TEXT NOT NULL,
  is_sandbox INTEGER NOT NULL DEFAULT 0
);

-- A product is one specific variant (model + configuration). Different capacities,
-- colors or configurations are different products sharing a family_key.
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  identity_key TEXT NOT NULL UNIQUE,
  family_key TEXT,
  name TEXT NOT NULL,
  brand TEXT,
  model TEXT,
  variant TEXT,
  category TEXT NOT NULL,
  specs TEXT NOT NULL DEFAULT '{}',
  description TEXT,
  image_url TEXT,
  released_on TEXT,
  source TEXT NOT NULL,
  is_sandbox INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS products_category ON products(category);

-- A listing is one offer for a product at one retailer in one condition.
CREATE TABLE IF NOT EXISTS listings (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  retailer_id TEXT NOT NULL REFERENCES retailers(id),
  external_id TEXT NOT NULL,
  condition TEXT NOT NULL DEFAULT 'new' CHECK (condition IN ('new','refurbished','used','open-box')),
  url TEXT,
  currency TEXT NOT NULL DEFAULT 'USD',
  current_price_cents INTEGER,
  list_price_cents INTEGER,
  in_stock INTEGER,
  last_checked_at TEXT,
  last_changed_at TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE (retailer_id, external_id, condition)
);
CREATE INDEX IF NOT EXISTS listings_product ON listings(product_id);

-- Append-only. Never updated or deleted.
CREATE TABLE IF NOT EXISTS price_observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id TEXT NOT NULL REFERENCES listings(id),
  observed_at TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  in_stock INTEGER,
  source TEXT NOT NULL,
  synthetic INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS obs_listing_time ON price_observations(listing_id, observed_at);

CREATE TABLE IF NOT EXISTS forecasts (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  listing_id TEXT REFERENCES listings(id),
  generated_at TEXT NOT NULL,
  horizon_days INTEGER NOT NULL,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok','insufficient_data')),
  price_at_generation_cents INTEGER,
  p_sale_30d REAL,
  expected_low_cents INTEGER,
  expected_high_cents INTEGER,
  recommendation TEXT,
  headline TEXT,
  confidence TEXT,
  payload TEXT NOT NULL,
  event_id TEXT,
  actor TEXT NOT NULL,
  evaluated_at TEXT,
  evaluation TEXT
);
CREATE INDEX IF NOT EXISTS forecasts_product ON forecasts(product_id, generated_at);

CREATE TABLE IF NOT EXISTS watches (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  target_price_cents INTEGER,
  notify_any_drop INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS watchlists (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  spec TEXT,
  status TEXT NOT NULL CHECK (status IN ('interpreting','active','paused','failed')),
  notify TEXT NOT NULL DEFAULT '{"newMatches":true,"priceDrops":true,"targetReached":true}',
  last_evaluated_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watchlist_candidates (
  watchlist_id TEXT NOT NULL REFERENCES watchlists(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  status TEXT NOT NULL CHECK (status IN ('match','over_budget','rejected','dismissed')),
  fit_score REAL,
  rationale TEXT,
  checks TEXT NOT NULL DEFAULT '[]',
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (watchlist_id, product_id)
);

CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('url','search','intent')),
  input TEXT NOT NULL,
  track INTEGER NOT NULL DEFAULT 0,
  target_price_cents INTEGER,
  watchlist_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued','working','completed','failed')),
  result TEXT,
  event_id TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT
);

-- Business events: the webhook outbox Grok Bot works from.
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  workflow TEXT NOT NULL CHECK (workflow IN ('onboarding','market')),
  payload TEXT NOT NULL,
  source TEXT NOT NULL,
  dedupe_key TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending','dispatched','running','completed','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  executor TEXT,
  summary TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  dispatched_at TEXT,
  started_at TEXT,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS events_status ON events(status, created_at);

-- Every capability invocation (by Grok Bot, the stand-in, the monitor or the system).
CREATE TABLE IF NOT EXISTS operations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT,
  actor TEXT NOT NULL,
  tool TEXT NOT NULL,
  input TEXT,
  summary TEXT,
  ok INTEGER NOT NULL,
  error TEXT,
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS operations_event ON operations(event_id);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  product_id TEXT,
  watchlist_id TEXT,
  event_id TEXT,
  dedupe_key TEXT NOT NULL UNIQUE,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, created_at);

CREATE TABLE IF NOT EXISTS integrations (
  name TEXT PRIMARY KEY,
  ok INTEGER,
  detail TEXT,
  last_ok_at TEXT,
  last_error_at TEXT,
  last_error TEXT,
  checked_at TEXT
);

-- Prices reported by outside sources about a product (e.g. all-time low across stores).
CREATE TABLE IF NOT EXISTS reference_prices (
  product_id TEXT NOT NULL REFERENCES products(id),
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  observed_on TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (product_id, source, kind)
);

-- Customers' personal API keys for their own agents (customer MCP). Only a hash is stored.
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read','write')),
  key_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS api_keys_user ON api_keys(user_id);

-- Development market simulator state (sandbox listings only).
CREATE TABLE IF NOT EXISTS sim_state (
  listing_id TEXT PRIMARY KEY,
  state TEXT NOT NULL
);
`;

let instance: DatabaseSync | null = null;
const statements = new Map<string, StatementSync>();

export function db(): DatabaseSync {
  if (instance) return instance;
  const file = databasePath();
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const d = new DatabaseSync(file);
  // WAL lets the two API processes share the file; NORMAL sync is durable enough under WAL.
  d.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
  d.exec(SCHEMA);
  const v = (d.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined)?.value;
  const seededBefore = !v && d.prepare("SELECT 1 FROM meta WHERE key = 'sandbox_seeded_at'").get();
  if ((v && v !== SCHEMA_VERSION) || seededBefore) throw new Error(`Database ${file} uses schema ${v ?? 1}, this build needs ${SCHEMA_VERSION}. Delete the file to recreate it.`);
  if (!v) d.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(SCHEMA_VERSION);
  instance = d;
  return d;
}

/** For tests: use a fresh database. */
export function resetDbForTests(file = ":memory:"): DatabaseSync {
  instance?.close();
  instance = null;
  statements.clear();
  process.env.DATABASE_PATH = file;
  return db();
}

function stmt(sql: string): StatementSync {
  let s = statements.get(sql);
  if (!s) {
    s = db().prepare(sql);
    statements.set(sql, s);
  }
  return s;
}

export function all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] {
  return stmt(sql).all(...params) as T[];
}

export function get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
  return stmt(sql).get(...params) as T | undefined;
}

export function run(sql: string, ...params: SQLInputValue[]) {
  return stmt(sql).run(...params);
}

export function tx<T>(fn: () => T): T {
  const d = db();
  d.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    d.exec("COMMIT");
    return out;
  } catch (err) {
    d.exec("ROLLBACK");
    throw err;
  }
}

export function getMeta(key: string): string | null {
  return get<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
}
