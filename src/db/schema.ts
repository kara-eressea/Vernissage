/**
 * SQLite schema for Vernissage.
 *
 * Transcribed from design.md "Data model". Kept portable (no SQLite-only column
 * types) so a later move to Postgres is straightforward. All timestamps are UTC
 * ISO strings; message content is never stored, only counts.
 *
 * This started as a single flattened baseline. The schema evolved through
 * incremental migrations up to version 7; those were collapsed into this
 * CREATE-everything baseline. Later changes add an incremental step in migrate.ts
 * (v8 added raffles.draw_disqualified; v9 dropped the redundant
 * idx_entries_raffle; v10 added the prior-winner and role entry gates; v11 added
 * the winner claim window; v12 added raffles.is_test; v13 added
 * wins.cooldown_waived; v14 backfilled null raffles.draw_mode to 'auto'; v15
 * added the distinct-active-days activity floor, a server-wide tenure default,
 * and the per-raffle open_to_all escape hatch, retiring the per-raffle
 * account-age override and new-member exemption; v17 added the members name
 * cache; v18 added the pending_raffles staging table for the dashboard's Raffle
 * Designer handoff; v19 froze each raffle's activity measurement at open in
 * raffle_activity_snapshot; v20 let a win stand without a raffle; v21 added
 * raffles.cooldown_free) and are also reflected here so a fresh database is
 * created at the current version directly.
 */

/** Current schema version, tracked via SQLite's `user_version` pragma. */
export const SCHEMA_VERSION = 21;

/**
 * The full current schema. Every statement is idempotent (IF NOT EXISTS), so
 * applying it to an already-created database is a no-op.
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS guilds (
  guild_id        TEXT PRIMARY KEY,
  audit_channel   TEXT,
  announce_channel TEXT,
  mod_role        TEXT,
  hourly_cap      INTEGER,
  default_cooldown_days        INTEGER,
  default_cooldown_count       INTEGER,
  default_min_account_age_days INTEGER,
  default_min_server_age_days  INTEGER,
  default_req_messages         INTEGER,
  default_req_days             INTEGER,
  default_req_active_days      INTEGER,
  timezone        TEXT,
  blacklist_generic_message INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT
);

CREATE TABLE IF NOT EXISTS counted_channels (
  guild_id   TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  mode       TEXT NOT NULL,
  PRIMARY KEY (guild_id, channel_id)
);

CREATE TABLE IF NOT EXISTS activity (
  guild_id  TEXT NOT NULL,
  user_id   TEXT NOT NULL,
  day       TEXT NOT NULL,
  count     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (guild_id, user_id, day)
);

-- No separate index on (guild_id, user_id, day): the activity PRIMARY KEY
-- already covers that lookup. Only the pruning-by-day index is added.
CREATE INDEX IF NOT EXISTS idx_activity_day
  ON activity (day);

CREATE TABLE IF NOT EXISTS raffles (
  raffle_id       INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id        TEXT NOT NULL,
  name            TEXT,
  description     TEXT,
  prize           TEXT,
  status          TEXT NOT NULL,
  starts_at       TEXT,
  ends_at         TEXT,
  winner_count    INTEGER NOT NULL DEFAULT 1,
  req_messages    INTEGER,
  req_days        INTEGER,
  -- Distinct active days required within the window: the member must have been
  -- active on at least this many separate UTC days, not just have the raw
  -- message total. Burst-resistant half of the activity gate (design.md
  -- "Entry flow"). Null/0 = no distinct-day floor.
  req_active_days INTEGER,
  -- DEPRECATED (schema v16): the per-raffle "rolling" activity window was
  -- removed — every raffle now anchors its window (and win cooldown) to its
  -- start. The column is retained, never read or written, and always 'start';
  -- safe to drop later.
  window_anchor   TEXT NOT NULL DEFAULT 'start',
  -- DEPRECATED (schema v15): the per-raffle account-age override and the
  -- days-based new-member exemption were replaced by a server-wide account-age
  -- default plus the per-raffle open_to_all escape hatch. Columns are retained
  -- (never read or written) to avoid a destructive migration; safe to drop later.
  new_member_exempt INTEGER NOT NULL DEFAULT 0,
  new_member_days INTEGER,
  min_account_age_days INTEGER,
  -- When set, this raffle skips every eligibility gate except the blacklist and
  -- the creator self-exclusion — a deliberate "anyone not banned may enter"
  -- escape hatch (design.md "Entry flow"). Off by default.
  open_to_all     INTEGER NOT NULL DEFAULT 0,
  -- Optional entry gates, all off/unset by default (design.md "Entry flow"):
  -- bar anyone who has ever won here, and require/exclude a single role. The
  -- creator self-exclusion needs no column (it reads created_by at entry time).
  exclude_prior_winners INTEGER NOT NULL DEFAULT 0,
  required_role_id TEXT,
  excluded_role_id TEXT,
  cooldown_days   INTEGER,
  cooldown_count  INTEGER,
  -- Winner claim window in hours; null/0 = off. When set, each winner must claim
  -- before their per-win deadline or the scheduler rerolls the slot (design.md
  -- "Winner claim window").
  claim_window_hours INTEGER,
  -- Test raffle: badges the announcement as prize-free and keeps its result
  -- eligibility-neutral — a test win never gates a member's future entries and a
  -- drawn test raffle never advances a count-based cooldown (design.md "Test
  -- raffles"). Off by default.
  is_test         INTEGER NOT NULL DEFAULT 0,
  -- Cooldown-free raffle: entry ignores the win cooldown (every other gate still
  -- applies), and its wins never gate anyone later — not the cooldown, not the
  -- prior-winner bar — nor does it count as a raffle skipped for a count-based
  -- cooldown (design.md "Cooldown-free raffles"). Off by default.
  cooldown_free   INTEGER NOT NULL DEFAULT 0,
  -- 'auto' or 'manual'. Set to 'auto' at draft creation (and backfilled by
  -- v14) so the stored value always matches the wizard's pre-selected default.
  draw_mode       TEXT,
  channel_id      TEXT,
  message_id      TEXT,
  entrants_hash   TEXT,
  draw_commitment TEXT,
  draw_secret     TEXT,
  -- JSON array of entrant ids disqualified by the draw failsafe (left the guild
  -- or blacklisted at draw). Frozen at draw so a later reroll excludes them and
  -- reproduces the selection over the same committed entrant list. Null until a
  -- draw disqualifies someone.
  draw_disqualified TEXT,
  drand_round     INTEGER,
  -- When the activity snapshot was frozen (the raffle's open instant), or null
  -- for a raffle whose measurement is still computed live (v19).
  activity_snapshot_at TEXT,
  created_by      TEXT,
  created_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_raffles_guild_status
  ON raffles (guild_id, status);

CREATE TABLE IF NOT EXISTS entries (
  raffle_id      INTEGER NOT NULL,
  user_id        TEXT NOT NULL,
  entered_at     TEXT,
  removed_at     TEXT,
  removed_reason TEXT,
  -- No separate index on raffle_id: the (raffle_id, user_id) PRIMARY KEY already
  -- has raffle_id as its leading column, covering hasEntry/listEntrants.
  PRIMARY KEY (raffle_id, user_id)
);

CREATE TABLE IF NOT EXISTS wins (
  win_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Nullable since v20: an imported win (source 'external') records a prize won
  -- before the bot existed, or outside it, and has no raffle of its own.
  raffle_id  INTEGER,
  -- The guild the win belongs to. Denormalised from raffles at v20 so a win no
  -- longer needs a raffle to be guild-scoped; the eligibility reads key on this
  -- column rather than joining through raffles (design.md "Win cooldown").
  guild_id   TEXT,
  -- 'raffle' (drawn by this bot) or 'external' (recorded by a moderator with
  -- /raffle-mod record-win). Only the source differs — an external win gates the win
  -- cooldown and the prior-winner bar exactly like a real one.
  source     TEXT NOT NULL DEFAULT 'raffle',
  -- Free-text note on an imported win: which event or old raffle it was. Shown
  -- to moderators only, never in a public post.
  note       TEXT,
  user_id    TEXT NOT NULL,
  won_at     TEXT,
  rerolled   INTEGER NOT NULL DEFAULT 0,
  claim_deadline TEXT,               -- claim window: deadline to claim by (null = no claim)
  claimed_at     TEXT,               -- when the winner claimed, null until claimed
  -- Set by /raffle-mod reset to waive this win from gating re-entry: waived wins
  -- drop out of getUserWins, lifting both the win cooldown and the prior-winner
  -- bar for that member. The win record itself (winner, claim) is preserved.
  cooldown_waived INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_wins_user
  ON wins (user_id);

CREATE INDEX IF NOT EXISTS idx_wins_raffle
  ON wins (raffle_id);

-- The eligibility read (getUserWins) is by guild and member, and since v20 it no
-- longer reaches that pair through raffles.
CREATE INDEX IF NOT EXISTS idx_wins_guild_user
  ON wins (guild_id, user_id);

CREATE TABLE IF NOT EXISTS blacklist (
  guild_id   TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  banned_by  TEXT,
  reason     TEXT,
  banned_at  TEXT,
  expires_at TEXT,
  PRIMARY KEY (guild_id, user_id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  event_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id   TEXT,
  raffle_id  INTEGER,
  event_type TEXT NOT NULL,
  actor_id   TEXT,
  payload    TEXT,
  created_at TEXT
);

-- audit_log is only read by raffle id (getAuditForRaffle); a raffle_id index
-- serves that seek. No query filters by guild_id, so no guild-leading index.
CREATE INDEX IF NOT EXISTS idx_audit_raffle
  ON audit_log (raffle_id);

CREATE TABLE IF NOT EXISTS wizard_state (
  raffle_id  INTEGER PRIMARY KEY,
  step       TEXT NOT NULL,
  updated_at TEXT
);

-- A name cache so the dashboard can label ids for a layperson (the web process
-- has no gateway or token to resolve names itself). Written by the bot as it
-- sees a user — on a counted message and at raffle entry — and backfilled for
-- past entrants at startup. This is identity metadata (handle + server display
-- name), never message content; it is refreshed as a member is seen again and
-- is scoped per guild like every other table (design.md "Member name cache").
CREATE TABLE IF NOT EXISTS members (
  guild_id     TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  username     TEXT,             -- Discord handle, e.g. "alice"
  display_name TEXT,             -- server nickname, else global display name
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (guild_id, user_id)
);

-- Inert staging for the dashboard's Raffle Designer handoff (design.md "Raffle
-- Designer handoff", docs/dashboard.md). The bot stages a composed-but-unpublished
-- raffle spec here (via its authenticated internal endpoint — the web tier never
-- writes), keyed by a friendly single-use claim token bound to the staging
-- moderator. A moderator redeems it in-guild with /raffle-mod from-design, which
-- re-authorises, re-validates, confirms, and only then creates the real raffle.
-- Nothing here is visible to members, entries, or the draw; unredeemed rows
-- expire (expires_at) and are swept. spec_json holds the validated raffle fields
-- (UTC-normalised schedule) ready to apply.
CREATE TABLE IF NOT EXISTS pending_raffles (
  token              TEXT PRIMARY KEY,
  guild_id           TEXT NOT NULL,
  staged_by_user_id  TEXT NOT NULL,
  spec_json          TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  expires_at         TEXT NOT NULL,
  redeemed_at        TEXT,
  redeemed_raffle_id INTEGER
);

CREATE INDEX IF NOT EXISTS idx_pending_expires
  ON pending_raffles (expires_at);

-- The activity measurement each raffle was judged on, frozen at the moment it
-- opened (design.md "Entry flow"). Eligibility is decided when the doors open:
-- messages sent after that cannot create it, not even later the same UTC day,
-- which the day-resolution window would otherwise allow. Only the *activity*
-- half is frozen — blacklist, roles, and tenure stay live at entry time.
-- Rows are written inside the scheduled -> open transition, one per member with
-- counted activity in the window. A raffle with no rows (opened before this
-- existed, or opened while the bot was offline) falls back to live computation.
CREATE TABLE IF NOT EXISTS raffle_activity_snapshot (
  raffle_id    INTEGER NOT NULL,
  user_id      TEXT NOT NULL,
  messages     INTEGER NOT NULL,
  active_days  INTEGER NOT NULL,
  PRIMARY KEY (raffle_id, user_id)
);
`;
