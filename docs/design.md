# Vernissage - Design Document

## Overview
Vernissage is a Discord bot that runs free raffles within a single server
(the Musicorum). Entry is gated by an
activity requirement (minimum messages over a recent period). Winners may be
subject to a cooldown before entering again. All raffle operations are
auditable to allay concerns about rigging.

Activity affects eligibility only. Every eligible entrant gets exactly one
entry with equal odds.

## Goals
- Run scheduled raffles with defined start and end times.
- Gate entry on recent server activity (at least X messages in last Y days).
- Enforce a per-user cooldown after winning (cannot enter for Z days, or the
  next N raffles, configurable).
- Allow moderators to blacklist users from raffles (temporary or permanent).
- Make draws verifiable by third parties (provably fair).
- Log all significant actions to an audit channel.

## Non-goals
- Paid entries or prize fulfilment (handled by humans).
- Weighted entries or bonus tickets.
- Cross-server raffles (a raffle belongs to one guild). The bot can run in more
  than one guild via the GUILD_IDS allowlist, but each guild's raffles,
  activity, wins, blacklist, and config are independent and never mixed.

## Key constraint: message counting
Discord's API provides no per-user message statistics. The bot must count
messages itself via the gateway, starting from the moment it is installed.

- Subscribe to Guild Messages events. Message content is not needed for
  counting, so the privileged Message Content intent can be avoided.
- Store daily per-user counts (see schema). Raw message content is never
  stored.
- History backfill is unreliable (rate limits, deleted messages) and is out of
  scope. Communicate clearly that activity tracking begins at bot install.
- Configurable counting rules per guild:
  - Channels to include or exclude (e.g. exclude bot-command channels).
  - Optional cap on counted messages per user per hour, to blunt spam.
  - Ignore messages from bots and webhooks.
- **Messages in threads count, under the parent channel's rule.** A thread has
  its own channel id, but activity in it is activity in the channel it hangs
  from, so both sides resolve a thread to its parent: the gateway path when a
  message arrives, and `/raffle-mod config channels` when a moderator stores a rule
  (picking a thread stores the rule on its parent and says so). A rule keyed on a
  thread's own id would match nothing. Forum posts follow the same rule — the
  forum channel is the parent. Private threads are the exception the bot cannot
  fix: the gateway delivers their messages only to a bot that is a member of the
  thread, so they are not counted unless it is.
- **A message can be dropped before it is counted, and that is now visible.**
  The Discord library resolves a message's channel from its cache and silently
  discards the event when the channel is missing — no event, no error. Archived
  threads are the realistic case: only *active* threads arrive when the bot
  connects, and the library evicts archived ones on a timer. A watchdog on the
  raw gateway stream (`src/discord/droppedMessages.ts`) therefore counts and logs
  every countable message that arrives for an uncached channel, and fetches that
  channel so later messages in it are delivered normally; `/raffle-mod config show`
  reports the tally when it is non-zero. The message that triggered the recovery
  is still not counted — recovering it would mean a second implementation of the
  counting path, which is deliberately not done.
- Anti-spam judgment calls beyond this are left to moderators, who can
  blacklist offenders.
- Activity window: the Y-day window always ends at the raffle's start, so
  post-announcement activity cannot create eligibility. This anchoring is the
  main anti-spam measure and is not configurable — every raffle is judged on the
  same window, evaluated at entry time. (A per-raffle "rolling" window ending at
  the entry attempt was removed: it let members qualify by posting after the
  announcement, the opposite of the gate's purpose, and was an easy
  mis-configuration. The `/raffle-mod eligible` snapshot, which has no raffle start,
  necessarily ends its window at "now" — see "Listing the eligible pool".)
- With daily buckets the resolution is one UTC calendar day. If hour
  precision is ever needed, switch the activity table to hourly buckets;
  the check logic is unchanged.

### Activity retention
Counted activity is kept for **180 days**, and the pruner additionally never
deletes a day that a `scheduled` or `open` raffle is still judging entrants on —
whichever of the two reaches further back wins, less a one-day safety margin.

The second half is not belt-and-braces, it is the correctness condition. A
raffle's activity window is anchored at its **start**, so it stays fixed while
the raffle runs and recedes further into the past every day. Retention measured
from *now* therefore erodes an open raffle's own window from underneath it: a
raffle open for longer than its lookback would judge late entrants on a truncated
window and reject people who in fact qualified. Because `req_days` has no upper
bound and a raffle can stay open indefinitely, no flat horizon — 180 days or
otherwise — can guarantee this on its own; the anchor is what does.

The 180-day horizon replaced a rule that kept only the longest lookback in use.
That was minimal but too tight: it deleted the history the dashboard's trend and
per-raffle views want, and it is what let the window erosion happen. The cost is
small — one row per member per active day, a few thousand rows a year for a
server of this size — and message content is still never stored.

## Core concepts

### Raffle lifecycle
```
draft -> scheduled -> open -> closed -> drawn -> completed
                        \-> cancelled (from any pre-drawn state)
```
- **draft**: created by a mod, editable, not visible to users.
- **scheduled**: has start/end times, announced or silent until start.
- **open**: entries accepted between start and end time. A member may withdraw
  their own entry (`/raffle withdraw`) while the raffle is open: the entry is
  soft-removed with reason "withdrawn" and an `entry_withdrawn` audit row, and
  the member may re-enter freely while it stays open — re-entry reinstates the
  removed row and runs the full eligibility checks again. A moderator may do the
  same *for* a member who cannot manage it themselves
  (`/raffle-mod remove-entry`): same rules, same freedom to re-enter, recorded as
  reason "withdrawn by mod" with an `entry_withdrawn_by_mod` audit row that names
  both the moderator and the member. Assisting is deliberately not sanctioning —
  barring someone is the blacklist's job, and that path writes `entry_removed`
  instead. The entry message is
  one blockquote card — heading, description, then Prize / Starts / Ends /
  Hosted by / Entries — re-edited in place as entries arrive so the count stays
  live. The eligibility line is rendered as subtext and deliberately vague
  ("you must have been active in the X days …", no message count) so the
  activity bar cannot be gamed by a burst of filler messages. The private
  entry-failure and status replies are equally vague about activity (a pass or
  a "not enough yet", never have/need counts, which would let a member farm
  precisely to the bar); non-gameable numbers — account age, cooldown
  remaining — are stated exactly.
- **closed**: end time reached, entries frozen, awaiting draw. The entry
  card is edited to drop the Enter button (via the stored `message_id`) and
  state that entries are closed.
- **drawn**: winner(s) selected and announced; the entry card's closed notice
  is replaced by the winner line (kept current across rerolls).
- **completed**: prize handled, raffle archived.
- **cancelled**: aborted by a mod; logged with reason.

The scheduler (a periodic task, e.g. every 30 seconds) transitions raffles
between scheduled/open/closed based on stored UTC timestamps. The draw can be
automatic at close or manually triggered by a mod (configurable per raffle).

### Entry flow
1. User clicks the Enter button on the raffle message (or uses /raffle enter).
2. Bot checks, in order:
   - Raffle is open.
   - User is not blacklisted.
   - User is not the raffle's creator. A raffle's creator (the mod who made it,
     stored in `raffles.created_by`) can never enter their own raffle. This is
     always enforced and needs no configuration or extra storage.
   - **Open to everyone**: if the raffle sets `open_to_all`, every check below is
     waived — anyone not blacklisted (and not the creator) may enter. It is the
     deliberate escape hatch for a "no requirements" raffle and it overrides the
     activity, account-age, tenure, cooldown, and prior-winner gates alike (so
     even a recent or prior winner can enter). It cannot be combined with a role
     gate; the wizard rejects that combination. When it is off, the remaining
     checks apply, in order:
   - Role gates, if configured (both optional, off by default): the user holds
     the raffle's `required_role_id`, and does not hold its `excluded_role_id`.
     Roles are read live from the guild member object at check time, so gaining
     or losing a role takes effect immediately; no membership is stored.
   - User's Discord account meets the minimum account age, if set. This is a
     **server-wide default** (`guilds.default_min_account_age_days`), not a
     per-raffle setting; it is derived from the user id snowflake, no extra
     storage needed.
   - User has been in the server at least the minimum tenure, if set. Also a
     **server-wide default** (`guilds.default_min_server_age_days`): a lockout
     that keeps brand-new joiners from entering for their first N days, closing
     the join-for-the-raffle path. The join date is read live from the guild
     member object at check time; a leave-and-rejoin resets it, and an unknown
     join date fails the check (a tenure we cannot verify blocks entry).
   - User is not within a win cooldown — skipped on a **cooldown-free** raffle
     (see "Cooldown-free raffles"), which waives this one check and nothing else.
   - If the raffle has `exclude_prior_winners` set, the user has no prior
     non-rerolled win in this guild (a lifetime bar, distinct from the win
     cooldown's time/count window; off by default). A rerolled/disqualified win
     does not count, mirroring the cooldown rule.
   - User meets the activity requirement (measured once, when the raffle opened —
     see "Eligibility locks at open" below): at least **X messages** spread across
     at least **K distinct active days** within the Y-day window (a day counts
     as active with any single counted message). The two floors are independent
     — a member can fail on either the total or the spread. The distinct-day
     floor is what makes the gate burst-resistant: a single day of greetings,
     however loud, is one active day and cannot satisfy a multi-day requirement,
     so measured activity reflects sustained participation rather than one
     session. Both X and K are server defaults a raffle may override
     (`req_messages`/`req_days`/`req_active_days`); K of 0 imposes no spread
     floor (volume-only, the old behavior). The activity window always ends at
     the raffle's start, so activity after the announcement never counts (there
     is no per-raffle anchor choice).
   - User has not already entered.

All of these are evaluated at entry time and short-circuit on the first failure,
so a rejected user is told exactly which gate they failed and is never recorded
as entered — they cannot mistake ineligibility for a lost draw. The exact
activity thresholds (X and K) are never shown to members — not on the entry
card, the failure reply, or /raffle status — so the bar cannot be farmed to;
non-gameable gates (account age, tenure, cooldown) are stated exactly.

**Nor is the dimension.** A member who fails the activity gate is not told
*which* floor they missed, only that they were not active enough. Naming it is
tempting — someone who cleared X comfortably and failed only on K reads the
generic line as a message-count problem, and at least one has concluded their
messages were not being counted at all — but "post on more separate days" is a
directly actionable route to the bar, and a gate that tells you which dial to
turn is one you can farm. The full picture lives behind the moderator login
instead: the dashboard's per-raffle eligibility report shows each member's exact
messages and active days against the raffle's bar, and the raffle-detail page
breaks the blocked members down by which floor they missed. Moderators can
therefore explain a rejection precisely, in their own words, without the bot
publishing the shape of the bar to everyone.
3. On success: entry recorded, ephemeral confirmation to user, audit log
   entry written.
4. On failure: ephemeral message explaining which check failed (mods may
   configure whether blacklist rejections give a generic message instead).

### Eligibility locks at open
When a raffle opens, its activity measurement is **frozen**: every member's
counted messages and distinct active days over the window are computed once, at
that instant, stored in `raffle_activity_snapshot`, and never re-measured. The
entry gate judges those figures for the raffle's whole run.

This is what makes "activity after the announcement cannot create eligibility"
actually true. The window is anchored at the raffle's start, but activity is
stored in whole UTC days, so its end day is the *entire* day the raffle opened —
messages sent minutes after the doors opened landed inside the window and could
push a member over the bar. The hole was as wide as the raffle's opening hour: up
to 24 hours for a raffle opening just after midnight UTC. It was observed in
practice, a member becoming eligible 22 minutes into a raffle by replying to the
announcement.

Only the **activity** half locks. Blacklist, role gates, and server tenure stay
live at entry time, so a member banned mid-raffle loses their entry rights and one
who gains a required role gains them. What you *did* is frozen; who you *are* is
current.

Consequences worth knowing:
- A member absent from an existing snapshot had no counted activity in the window
  — a zero measurement, not a missing one.
- A raffle with no snapshot (one that opened before this existed) falls back to
  measuring live, so raffles already running when this shipped are unaffected.
- A raffle that opens while the bot is offline is frozen by the startup
  reconcile, later than its true open instant, so its start-day bucket may
  already include post-announcement messages. The reconcile logs this. Accepting
  it is deliberate: the alternative — discarding the whole start day — would
  penalise members who were honestly active earlier that day.
- `/raffle-mod reset <user> activity` re-measures that member's frozen row for every
  open raffle (see "Resetting eligibility"), so the tool still bites mid-raffle.

### Win cooldown
- Configurable per guild, overridable per raffle.
- Two modes, either or both:
  - Time-based: cannot enter for Z days after a win.
  - Count-based: must skip the next N raffles after a win.
- Checked at entry time against the wins table, but the time-based mode is judged
  as of the raffle's start (like the activity window), not the entry attempt: a
  raffle that opens while a member is still cooling down is closed to them for its
  whole run, even if the cooldown lapses before they click Enter — so a cooldown
  can't be beaten by waiting out the last days of it inside an already-open
  raffle. (The count-based mode needs no such anchoring: a still-open raffle has
  not been drawn, so it never counts toward "raffles skipped since the win",
  which already keeps the next raffle closed to a fresh winner.)
- "Raffles since last win" (the count mode) means raffles in the guild whose
  draw has completed (status `drawn` or `completed`) and whose start time is
  after the user's most recent non-rerolled win. A rerolled (disqualified) win
  does not gate re-entry. Test and cooldown-free raffles are not counted.
- The cooldown that gates an entry is the one **of the raffle being entered**
  (its own override, else the guild default), applied to the member's whole win
  history. The cooldown set on the raffle that was *won* plays no part later — so
  leaving it blank on a casual raffle does not spare its winners; that is what a
  cooldown-free raffle is for.

### Imported wins
A server that ran raffles before installing the bot has a history the bot cannot
see, and a fresh install would let everyone who just won enter again immediately.
`/raffle-mod record-win <user> <won-at> [note]` records one of those wins so it counts.

- An imported win is an ordinary win in every way that gates entry: it feeds the
  **time-based cooldown** (measured from the date the moderator gives, so it must
  be a real historical one — a future date is refused), it feeds the
  **count-based cooldown** (raffles drawn here since that date already count as
  skipped), and it triggers the **prior-winner bar** on a raffle with
  `exclude_prior_winners`. That last one is deliberate: "has won here before"
  means the community, not this bot.
- It is *not* a raffle. It has no entrants, no draw, no claim window, and it never
  appears in the verifier, the raffle history, or `countRafflesSince` — so
  importing a win never advances anyone else's count-based cooldown. This is why
  a win no longer requires a raffle row (schema v20): synthesising a raffle to
  hang it on would have polluted all four.
- The note is free moderator text (which event it was). It is stored and shown on
  the dashboard, but never posted — the audit-channel line states who and when,
  never the note, mirroring the blacklist rule.
- Every import writes an `external_win_recorded` audit row and mirrors a line to
  the audit channel. The undo is `/raffle-mod reset <user> cooldown`, which waives
  imported wins along with drawn ones.

### Winner claim window
- Optional, per raffle (`claim_window_hours`), off by default. When set, a winner
  must claim their prize before a per-win deadline or forfeit the slot.
- At draw, each winner's `wins.claim_deadline` is set to the draw instant plus the
  window; `wins.claimed_at` is null until they claim. A winner claims with
  `/raffle claim` (the public winner announcement tells them to and shows the
  deadline). Claiming is idempotent and guarded, so a double-click or a race with
  the expiry sweep records at most one claim.
- An in-process sweep (alongside the scheduler's other periodic tasks) finds wins
  whose deadline has passed with no claim, on raffles still `drawn`, and rerolls
  each lapsed slot via the normal reroll (reason `unclaimed`): the same base seed,
  the disqualified/rerolled ids excluded, the next eligible entrant selected over
  the frozen committed list — so it stays provably fair. The replacement starts
  its own claim window from the reroll instant, and a still-unclaimed replacement
  is caught on a later sweep. When the eligible pool is exhausted the reroll fills
  no slot and logs it (`no_eligible_winners`, mirroring the draw failsafe). The
  sweep also runs once at startup, catching deadlines that lapsed while offline.
- A claim writes a `win_claimed` audit row; the reason on an `unclaimed` reroll
  stays in the audit payload, not the public post, mirroring the blacklist rule.

### Test raffles
- Optional, per raffle (`is_test`), off by default. A test raffle lets mods
  rehearse the full flow in a live server without awarding a prize or disturbing
  anyone's standing.
- It runs through every normal stage (schedule, open, entry, close, draw) and
  applies every eligibility gate exactly as a real raffle would, so what mods
  see is representative. Only two things change:
  - **Prize-free badge.** The entry message, summary, public winner
    announcement, and audit commitment/result posts are all marked as a test
    with no prize.
  - **Eligibility-neutral result.** A test win never gates the winner's future
    entries: it is excluded from the win-cooldown history and the prior-winner
    bar (both read the same win history via `getUserWins`, which skips
    `is_test` raffles). A drawn test raffle is likewise excluded from
    `countRafflesSince`, so it never advances anyone's count-based cooldown. The
    win row is still written (so the claim flow can be tested), just ignored by
    the eligibility checks.
- Nothing else is special-cased: activity counting, the provably-fair draw, and
  the audit trail all behave normally, so a test raffle is a faithful dry run.

### Cooldown-free raffles
- Optional, per raffle (`cooldown_free`), off by default. For a casual raffle —
  often several winners — that should neither shut anyone out for a recent win
  nor use up its winners' eligibility.
- It is an ordinary raffle in every other way: a real prize, the full draw and
  claim flow, the audit trail, and a row in the history. Only two things change:
  - **Entering ignores the win cooldown.** The cooldown check in "Entry flow" is
    skipped, and only that one: blacklist, creator, role gates, account age,
    tenure, activity, and duplicate entry all apply as usual. The raffle's own
    prior-winner bar (`exclude_prior_winners`) still applies too, because it is a
    separate, explicit choice made on that raffle; it is not a cooldown.
    (Contrast "open to everyone", which waives every gate.)
  - **Winning it gates no one.** Its wins are left out of the win history the
    cooldown and the prior-winner bar read (`getUserWins` skips them, as it skips
    test-raffle wins), so they count toward no later cooldown and do not make the
    winner a "prior winner". A drawn cooldown-free raffle is also left out of
    `countRafflesSince`: a member who is cooling down could have entered it, so it
    is not a raffle they sat out, and it does not serve a count-based cooldown.
- **It says so openly** wherever someone could be confused: the entry card (in
  place of the cooldown line), `/raffle status`, the public winner announcement
  ("the win doesn't count toward any cooldown"), the wizard summary, the
  `raffle_scheduled` audit row and its audit-channel line, and a "Cooldown-free"
  marker on the dashboard's history, raffle-detail, and eligibility pages. Without
  that marker, a winner from it entering the next raffle would look like a
  cooldown that failed.
- The win rows are written as usual, so the winner and claim history stay
  complete; only their effect on eligibility is removed, much as with a
  `/raffle-mod reset` waiver, but decided in advance for the whole raffle.
- It is independent of the test-raffle setting: a test raffle still checks the
  cooldown at entry, so a mod can rehearse either kind.

### Resetting eligibility
- Mod-only command: /raffle-mod reset <user> <scope>. A maintenance tool for when a
  raffle goes wrong (a mis-scheduled test that awarded a real cooldown, a spam
  wave that inflated someone's counts, a win that should not have gated re-entry).
  It is always scoped to one member in one guild and never touches anyone else.
- Scopes:
  - **cooldown**: waive the member's still-gating wins in this guild
    (`wins.cooldown_waived = 1`), which lifts both the win cooldown and the
    prior-winner bar (both read `getUserWins`). The win rows are preserved —
    winner and claim history stay intact — only their re-entry-gating effect is
    removed. Idempotent. **Imported wins are waived too** (see "Imported wins"):
    the waive is scoped on `wins.guild_id`, not on a raffle, precisely so the
    undo reaches a win that never had one.
  - **activity**: delete the member's counted-message history in this guild
    (their `activity` rows) *and* drop any counts still buffered in memory
    (`MessageCounter.forgetUser`), so the next flush can't re-create what was
    just deleted. It also **re-measures that member's frozen row** in every open
    raffle (see "Eligibility locks at open"): an open raffle judges the
    measurement taken when it opened, so without this the reset would leave the
    inflated figure standing and silently do nothing where it matters most — a
    spam wave discovered mid-raffle is exactly when a mod reaches for this.
    Only that member's row is touched; everyone else's stays as frozen.
  - **all**: both of the above.
- Every reset writes an `eligibility_reset` audit_log row (with the scope and the
  affected counts) and mirrors a count-free line to the audit channel — the audit
  formatter shows the scope but never the numbers, mirroring the activity-privacy
  rule. A reset that finds nothing to clear still runs and is still logged.
- Not in scope: it does not lift a blacklist (use /raffle-mod unban) and does not
  remove active entries.

### Listing the eligible pool
- Mod-only command: /raffle-mod eligible. A read-only snapshot of who would be
  eligible *right now* under the guild's default entry settings, with no raffle
  in play — a standing view of the pool a new raffle would draw from, so a mod
  can sanity-check the defaults before opening one. It changes no state and
  writes no audit row.
- It reuses the same pure eligibility check the entry flow uses, so the report
  can never drift from the real gate. It is not, and cannot be, a preview of a
  *specific* raffle — there is no raffle, so the per-raffle fields (role gates,
  the prior-winner bar, the open-to-all escape hatch) are not applied. The
  server-tenure floor is also skipped: like the entry snapshot it has no member
  join dates. What it does apply are the guild-wide bars it can evaluate from
  stored data: not blacklisted, account old enough
  (`default_min_account_age_days`), off any win cooldown
  (`default_cooldown_days`/`default_cooldown_count`), and the default activity
  requirement — `default_req_messages` across `default_req_active_days` distinct
  days within `default_req_days` (the distinct-day floor **is** applied, since
  the daily buckets are stored).
- The activity window **ends now** — a real raffle anchors its window to its
  start, but a no-raffle snapshot has no start to anchor to, so "the last Y days"
  ending now is the only meaningful reading.
- It is a DB-only view: candidates are enumerated from the `activity` table, so
  it needs a default activity requirement to apply and it cannot see members who
  have never sent a counted message. Enumerating the full membership would need a
  privileged member fetch the bot does not assume; the activity-scoped
  approximation is deliberate.
- Because the report is mod-only and ephemeral, it may state the applied default
  numbers — the activity-privacy rule (never publish the message bar to members)
  governs member-facing surfaces, not a moderator read-out; the same numbers are
  already shown by /raffle-mod config show.

### Blacklist
- Mod-only commands: /raffle-mod ban, /raffle-mod unban, /raffle-mod banlist.
- Fields: user, banned by, timestamp, optional reason, optional expiry.
- Banning a user with an active entry in an open raffle removes that entry;
  the removal is logged to the audit channel with a timestamp.
- Reasons are visible to mods only; the audit channel shows that a removal
  happened without necessarily showing why.

## Provably fair draw
Goal: anyone can verify the winner was selected fairly, without trusting the
bot operator.

Recommended scheme (commit-reveal plus public randomness):
1. At raffle close, the bot publishes the frozen entrant list (user ids,
   sorted) and its SHA-256 hash to the audit channel.
2. The bot commits to a draw formula in advance, for example:
   - `seed = SHA-256(entrant_list_hash + drand_round_R_signature)`
   - where R is a specific future drand round number announced at close.
3. When round R is published by the drand beacon (public, verifiable,
   unpredictable), the bot computes the seed, derives an index
   (`seed mod entrant_count`), and announces the winner.
4. Anyone can recompute all steps from public data.

For multiple winners, iterate the hash (seed_n = SHA-256(seed_{n-1})) and
skip already-selected indices.

Fallback if drand integration is deferred for v1: commit-reveal with a bot
secret (publish SHA-256(secret) before close, reveal secret after draw). This
proves no rerolling but still requires trusting that the secret was not chosen
after seeing entrants, so prefer drand for the final version.

v1 implements this fallback. At close the bot freezes the entrant list, stores
its hash (`raffles.entrants_hash`), generates a random secret, and stores the
secret (`raffles.draw_secret`) alongside its commitment
(`raffles.draw_commitment = SHA-256(secret)`); the hash and commitment are
published to the audit channel. Persisting the secret and commitment on the
raffle row means a restart between close and draw loses nothing. At draw the
seed is `SHA-256(entrant_list_hash + ":" + secret)` and the secret is revealed with
the results. The randomness source sits behind `deriveSeed(entrants_hash,
randomness)`, so a drand round signature can replace the revealed secret later
without changing the selection code. The seed preimage is the two values joined
by a literal colon — `SHA-256("<hash>:<secret>")` — so a verifier must recompute
over exactly that string (the colon is part of the committed formula, not
prose).

**Reroll semantics.** A reroll re-runs the *same* selection from the *same*
base seed with the disqualified winner(s) added to an exclusion set: the seed
is iterated as usual but excluded ids are skipped, so surviving winners keep
their slots and the disqualified slot is filled by the next eligible id. This
is fully reproducible from public data (base seed + entrant list + disqualified
set) and needs no per-win seed stored. The disqualifying reason is recorded in
the audit_log row (mod-visible) but not published, mirroring the blacklist
rule.

Crucially, the reroll (and the draw failsafe below) re-run selection over the
*frozen committed entrant list* (the exact list the published hash covers), not
the current set of active entries. The draw failsafe soft-removes winners
who left or were blacklisted, so the live entry list can be smaller than the
committed one; those removed ids are frozen in `raffles.draw_disqualified` and
added back (then excluded) when reconstructing the committed list, so the
entrant count and therefore every selection index stay identical to the draw a
verifier reproduces from public data.

### Restores must not rewrite a published commitment
Once a commitment is published at close, it is a promise: the secret behind it
is fixed, and the draw that follows must be the one that commitment describes.
`commitOnClose` enforces this while the bot runs — it is a no-op once
`entrants_hash` is set, so a restart between close and draw reuses the stored
secret rather than minting a new one.

A restore can break the promise from outside, and so carries the same rule.
Restoring a backup taken *before* a raffle closed, onto a database where it has
since closed, hands the bot an uncommitted raffle: on startup it would commit
again with a fresh secret, publish a second commitment, and draw from a
different seed, so the winners it announces need not be the ones it already
announced. The restore tool therefore compares the archive against the database
it would replace and refuses when a published commitment would be discarded,
overridable only with an explicit `--rewrite-published-draws`. A backup taken
after the draw carries the same commitment and secret, so it restores freely and
reproduces the same winners. See "Data and backups" in the README for the
operator-facing steps.

## Auditability
- A designated audit channel (read-only for members) receives:
  - Raffle created, edited, opened, closed, drawn, cancelled.
  - Entry accepted (user, raffle, timestamp).
  - Entry removed (blacklist or withdrawal). A withdrawal a moderator made on
    a member's behalf names both of them, so the line cannot be read as the
    member having left or as the member having been sanctioned.
  - Blacklist additions and removals (without private reasons).
  - Eligibility resets (the scope, without the activity counts involved).
  - Draw commitment data and draw results with verification data.
- Some events are recorded in the database but deliberately **not** mirrored to the
  channel: staging a Raffle Designer handoff (`pending_raffle_staged`) is one — an
  inert staged spec isn't a real raffle yet, so it surfaces in the channel only
  when redeemed, via its own `raffle_created` / `raffle_scheduled` rows.
- All events also stored in the database with timestamps for export.
- Optional: /raffle-mod audit <raffle_id> command that outputs the full event
  history and verification instructions for a raffle.
- Privacy note: publish user ids or mentions, not message contents. Activity
  counts of non-entrants are never published.

## Commands (slash commands)

The full command surface — every subcommand, its options, and worked examples —
is documented in [commands.md](commands.md). This section records only the
*design intent* behind that surface; the behavioral rules each command enforces
live in the sections above (entry flow, cooldowns, the draw scheme, test raffles,
resetting eligibility), and commands.md links back to them.

- The surface is split by *audience*, not by feature, across two commands:
  `/raffle` is what members do (enter, withdraw, status, list, claim) and
  `/raffle-mod` is everything moderators do. Each is one command with
  subcommands, so the bot registers exactly two.
- The split is forced by Discord: `default_member_permissions` is a *command*
  level setting, inherited by every subcommand and overridable by none. A single
  command holding both audiences must pick one visibility for all of it — and
  picking the moderator's hid `/raffle withdraw` from the members who needed it.
- `/raffle` carries no permission default, so it is open to everyone.
  `/raffle-mod` defaults to Manage Server, so Discord hides it — and with it the
  list of what moderators can do — from ordinary members.
- That Discord-side gate is a visibility filter, never the authorisation. Every
  moderator subcommand independently re-checks the caller against the configured
  mod role at run time, so the answer does not change if a member reaches one
  anyway.
- **Authorisation is checked at the write, not only at the door.** A moderator
  action that spans several interactions — the creation wizard, the end-time
  correction modal, the Raffle Designer confirm — re-checks standing on every
  interaction, not just on the command that opened it. These flows are
  conversations, and a conversation can outlive the authority that started it: a
  moderator demoted, or the mod role reconfigured, part-way through must not
  still be able to confirm a raffle into existence at the end. Being *shown* a
  button is not permission to press it. The wizard checks on its dispatch rather
  than on its Confirm alone, so a step added later cannot land outside the check.
- The same applies to the *state* being acted on, not only to the actor: a modal
  left open outlives its raffle's status, so the end-time correction re-checks
  that the raffle is still open before writing. Both halves of the
  authorisation — the configured mod role and the member's standing — are read
  from the guild the interaction arrived in, and the raffle is scoped to that
  same guild; taking them from different guilds is the only way they could
  disagree about who may act, or about where.
- Visibility and authority are set separately in Discord, so they can disagree:
  a mod role without Manage Server passes the run-time gate but cannot *see*
  `/raffle-mod` until a server admin grants it the command in
  Server Settings → Integrations.
- Every option that takes a raffle id is an autocomplete picker, because the id
  is an implementation detail members were being asked to memorise. Each
  subcommand offers only the raffles it could act on — the ones the caller
  entered, the prizes they have not claimed, the closed raffles awaiting a draw.
  Offering a raffle the command will then refuse is worse than offering nothing,
  since presenting a choice reads as a promise it will work.
- Suggestions are never authorisation. The picker is a read; the handler
  re-checks everything on submit, so a raffle that changed state in between is
  refused exactly as a hand-typed id would be. It withholds two things only:
  other guilds' raffles, and — from non-moderators — the moderator surface's,
  so it cannot report a raffle's existence to someone the command would turn
  away.
- Command-surface changes must be reflected in commands.md in the same commit
  (see CLAUDE.md's source-of-truth rule).

### Raffle creation wizard (design)
The primary way mods create raffles, and the reason a raffle row is filled
incrementally rather than in one shot. Designed for non-technical users: no
options to memorize, sensible defaults from guild config, plain-language labels,
and nothing is published until the final confirmation. The step-by-step
walkthrough lives in [commands.md](commands.md#the-creation-wizard); the design
decisions that shape it:

- The raffle exists in draft status from step 1, so an abandoned wizard loses
  nothing; /raffle-mod edit reopens the wizard on a draft.
- Every raffle-level setting has a guild default, so the eligibility and draw
  steps can each be skipped with a "Use defaults" button.
- The optional entry gates (bar prior winners, require/exclude a role) live on a
  "More restrictions" sub-screen because Discord caps a message at five component
  rows; the creator self-exclusion is always on and needs no control. The draw
  step is at that cap (draw mode, prize mode, cooldown-free, the button row, the
  footer), so a new draw control has to replace one or move to a sub-screen.
- Validation happens per step with friendly error messages (for example end time
  before start time, or X of 0).
- Wizard state is keyed to the draft raffle id in the database, not held in
  memory, so a bot restart mid-wizard does not lose progress (see wizard_state).
- **A raffle stricter than the server default says so, with the cost.** When any
  activity dial is above the guild default, the eligibility step and the final
  summary carry an advisory naming the dial, both values, and roughly how many
  fewer members would qualify. It is *advisory only* — it never blocks creating
  the raffle. See "Stricter than the default" below.

### Stricter than the default
A raffle may set its own activity bar, and raising one quietly changes who can
enter. A live raffle that lifted its distinct-active-days floor from the server
default of 3 to 5 blocked members who would have qualified normally, and produced
two "why wasn't I eligible?" reports; nothing had surfaced that the raffle was
unusual, either while it was being built or afterwards.

- **Only stricter is flagged.** A looser raffle is a deliberate "open this one up".
- **The comparison is against the bar the gate applies**, not the raw columns: the
  gate reads `req_messages ?? 0` and `req_active_days ?? 0`, so an unset floor is
  *no floor* rather than the server default, and an unset window is one day.
  Comparing columns directly would report a wide-open raffle as strict.
- **The window runs the other way.** A *shorter* window is stricter — less time to
  accumulate the same messages — and it is only flagged when some activity floor
  applies at all, so a raffle with no floor is never warned about a window that
  gates nothing.
- **An open-to-everyone raffle is never flagged**: it waives the activity gate, so
  its numbers gate nothing.
- **The pool figure reuses the simulator.** Both bars are measured with the same
  non-activity settings so the difference isolates the activity change, and the
  measurement is over a window ending *now* (a draft has no start to anchor to),
  which the copy states. If the measurement fails, the dials are still named.
- The advisory carries **no recommendation**. It reports the cost at the point of
  decision; raising the bar on purpose is a legitimate choice.

The same advisory appears in the dashboard's Raffle Designer, beside the live pool
preview, from the same pure comparison.

## Data model (SQLite to start)

```sql
guilds (
  guild_id        TEXT PRIMARY KEY,
  audit_channel   TEXT,
  announce_channel TEXT,             -- default channel raffles announce in
  mod_role        TEXT,
  hourly_cap      INTEGER,          -- null = uncapped
  default_cooldown_days   INTEGER,
  default_cooldown_count  INTEGER,
  default_min_account_age_days INTEGER,  -- null = no requirement (server-wide)
  default_min_server_age_days  INTEGER,  -- tenure lockout, null = none (server-wide)
  default_req_messages    INTEGER,       -- default X for "Use defaults"
  default_req_days        INTEGER,       -- default Y for "Use defaults"
  default_req_active_days INTEGER,       -- default K (distinct active days)
  timezone        TEXT,                  -- IANA zone for wizard schedule input
  created_at      TEXT
)

counted_channels (
  guild_id   TEXT,
  channel_id TEXT,
  mode       TEXT,                  -- include or exclude
  PRIMARY KEY (guild_id, channel_id)
)

activity (
  guild_id  TEXT,
  user_id   TEXT,
  day       TEXT,                   -- ISO date, UTC
  count     INTEGER,
  PRIMARY KEY (guild_id, user_id, day)
)
-- retention: keep 180 days (see "Activity retention" below), and never prune a
-- day a scheduled or open raffle is still judging entrants on

raffles (
  raffle_id       INTEGER PRIMARY KEY,
  guild_id        TEXT,
  name            TEXT,
  description     TEXT,
  prize           TEXT,
  status          TEXT,             -- draft/scheduled/open/closed/drawn/completed/cancelled
  starts_at       TEXT,             -- UTC ISO timestamp
  ends_at         TEXT,
  winner_count    INTEGER DEFAULT 1,
  req_messages    INTEGER,          -- X
  req_days        INTEGER,          -- Y (window length)
  req_active_days INTEGER,          -- K, distinct active days required; null/0 = no spread floor
  -- DEPRECATED (schema v16): the "rolling" option was removed; the activity
  -- window always ends at the raffle start. Retained, unused, always 'start'.
  window_anchor   TEXT DEFAULT 'start',
  open_to_all     INTEGER DEFAULT 0, -- 1 = skip every gate but blacklist + creator self-exclusion
  -- DEPRECATED (v15): min_account_age_days, new_member_exempt, new_member_days are
  -- retained but unused — account age is now a server-wide default and the
  -- new-member exemption was replaced by open_to_all. Safe to drop later.
  exclude_prior_winners INTEGER DEFAULT 0, -- 1 = bar anyone who has won here before
  required_role_id TEXT,            -- must hold this role to enter; null = no gate
  excluded_role_id TEXT,            -- barred from entering if held; null = no gate
  cooldown_days   INTEGER,          -- null = guild default
  cooldown_count  INTEGER,
  claim_window_hours INTEGER,       -- winners must claim within N hours; null/0 = off
  is_test         INTEGER DEFAULT 0, -- 1 = test raffle: prize-free, eligibility-neutral
  cooldown_free   INTEGER DEFAULT 0, -- 1 = entry skips the win cooldown; its wins never gate (v21)
  draw_mode       TEXT,             -- auto or manual; 'auto' from draft creation
  channel_id      TEXT,             -- channel to announce in (override; else guild default)
  message_id      TEXT,             -- the entry message; edited at close to remove the Enter button
  entrants_hash   TEXT,             -- set at close
  draw_commitment TEXT,             -- SHA-256(secret), published at close (commit-reveal)
  draw_secret     TEXT,             -- the secret, revealed at draw
  draw_disqualified TEXT,           -- JSON array of ids the draw failsafe removed (frozen for reroll)
  drand_round     INTEGER,          -- committed at close (reserved for the drand path)
  created_by      TEXT,
  created_at      TEXT
)

entries (
  raffle_id  INTEGER,
  user_id    TEXT,
  entered_at TEXT,
  removed_at TEXT,                  -- null unless removed
  removed_reason TEXT,
  PRIMARY KEY (raffle_id, user_id)
)

wins (
  win_id     INTEGER PRIMARY KEY,
  raffle_id  INTEGER,               -- null for an imported win (see "Imported wins")
  guild_id   TEXT,                  -- the guild the win counts in; the eligibility read scopes on this
  source     TEXT DEFAULT 'raffle', -- 'raffle' (drawn here) or 'external' (imported by a moderator)
  note       TEXT,                  -- free text on an imported win; moderator-facing only
  user_id    TEXT,
  won_at     TEXT,
  rerolled   INTEGER DEFAULT 0,     -- 1 if later disqualified
  claim_deadline TEXT,              -- claim window: must claim by this instant; null = no claim
  claimed_at     TEXT,              -- when the winner claimed; null until claimed
  cooldown_waived INTEGER DEFAULT 0 -- 1 if /raffle-mod reset waived this win from gating re-entry
)
-- guild_id is denormalised from the raffle so a win can stand without one. It is
-- what scopes the cooldown read; joining through raffles would silently drop
-- every imported win.

raffle_activity_snapshot (
  raffle_id    INTEGER,
  user_id      TEXT,
  messages     INTEGER,           -- counted messages in the raffle's window
  active_days  INTEGER,           -- distinct active days in that window
  PRIMARY KEY (raffle_id, user_id)
)
-- Frozen when the raffle opens, and judged for its whole run (see "Eligibility
-- locks at open"). raffles.activity_snapshot_at records when; null means the
-- raffle predates snapshots and is measured live.

blacklist (
  guild_id   TEXT,
  user_id    TEXT,
  banned_by  TEXT,
  reason     TEXT,
  banned_at  TEXT,
  expires_at TEXT,                  -- null = permanent
  PRIMARY KEY (guild_id, user_id)
)

audit_log (
  event_id   INTEGER PRIMARY KEY,
  guild_id   TEXT,
  raffle_id  INTEGER,               -- nullable
  event_type TEXT,
  actor_id   TEXT,                  -- user or bot
  payload    TEXT,                  -- JSON details
  created_at TEXT
)

wizard_state (
  raffle_id  INTEGER PRIMARY KEY,   -- the draft raffle being built
  step       TEXT,                  -- basics/schedule/eligibility/draw/summary
  updated_at TEXT
)
-- Resumption pointer only: the collected values live in the draft raffles row,
-- so a restart mid-wizard resumes at the right step with nothing lost.

members (
  guild_id     TEXT,
  user_id      TEXT,
  username     TEXT,                 -- Discord handle, e.g. "alice"
  display_name TEXT,                 -- server nickname, else global display name
  updated_at   TEXT,
  PRIMARY KEY (guild_id, user_id)
)
-- See "Member name cache" below.

pending_raffles (
  token              TEXT PRIMARY KEY,  -- friendly single-use claim code, e.g. gentle-harbor-4821
  guild_id           TEXT,
  staged_by_user_id  TEXT,              -- only this moderator may redeem it
  spec_json          TEXT,              -- validated raffle fields, UTC-normalised schedule
  created_at         TEXT,
  expires_at         TEXT,              -- swept after this; 24h TTL
  redeemed_at        TEXT,              -- set when consumed
  redeemed_raffle_id INTEGER            -- the raffle it created
)
-- See "Raffle Designer handoff" below. Inert staging only; nothing here is
-- visible to members, entries, or the draw until a moderator redeems it.
```

### Member name cache
The dashboard runs as a separate, read-only process with no gateway and no bot
token (see docs/dashboard.md), so it cannot turn a user id into a name on its
own. The `members` table is a small cache the **bot** writes so the dashboard can
label ids with real names — otherwise a verification page or the eligibility
simulator would show a layperson nothing but 18-digit snowflakes.

- **Only the bot writes it.** The dashboard reads it read-only, like every other
  table. Names are captured off objects the bot already has: the author of a
  counted message (so anyone recently active is named), and the member on a
  raffle entry (so every entrant is named even if they never posted a counted
  message). Message-path writes are batched into the same 15-second flush as the
  counts and deduped, so naming adds no per-message write.
- **Backfill.** Entrants/winners that predate the cache (or never posted) are
  filled once at startup by a per-id REST lookup — which needs only the bot
  token, not the privileged `GuildMembers` intent — bounded per run so a large
  backlog is caught over a few restarts. A member who has since left resolves to
  their global handle (no server nickname).
- **This is identity metadata, not message content.** The "never store message
  content, only counts" rule is unchanged — a handle and a display name are not
  message content. Names are refreshed as a member is seen again, and are scoped
  per guild like everything else.
- **The id stays authoritative.** The provably-fair hash is computed over user
  *ids*, so the verifier always shows the id alongside the name — the name is a
  convenience label, never the value a skeptic recomputes.

### Raffle Designer handoff
The moderator dashboard (docs/dashboard.md) can *compose* a whole raffle — the
Raffle Designer — but the dashboard is read-only and never writes the database.
So composing and creating are split by a **claim-token handoff**, the one place
the dashboard reaches past read-only, kept narrow and bot-mediated:

- **Stage (dashboard → bot).** When the moderator clicks "Create in Discord", the
  dashboard POSTs the composed raffle to a small **authenticated endpoint on the
  bot** (localhost-bound, shared-secret; the bot is still the sole DB writer). The
  bot re-validates it through the same `validateDraft` the wizard uses — including
  converting the wall-clock schedule to UTC in the guild timezone — and stores it
  in `pending_raffles` under a friendly single-use token (`adjective-noun-NNNN`,
  e.g. `gentle-harbor-4821`), bound to that moderator. This writes a
  `pending_raffle_staged` audit row (not mirrored to the audit channel — the
  staged spec isn't a real raffle yet). The token is returned for the moderator to
  run in Discord.
- **Redeem (`/raffle-mod from-design <token>`).** The moderator runs the command in
  the server. The bot re-authorises them (moderator of *this* guild), checks the
  token is theirs, unredeemed, and unexpired, and shows an ephemeral summary with
  a **Confirm** button. Only on Confirm does it create the raffle — through the
  exact same scheduling seam the wizard's Confirm uses (create draft → apply the
  spec → re-validate → resolve + permission-check the announce channel → schedule
  → audit `raffle_created` + `raffle_scheduled`) — and mark the token redeemed.
- **Why this is safe.** The staged spec is inert: until redeemed it changes
  nothing a member, entry, or draw can see, and unredeemed rows are swept on a TTL.
  Authorization, the human confirmation, and the audit trail all happen at
  redemption in Discord — exactly as if the moderator had built the raffle in the
  wizard, because from the bot's side they did. The token's entropy is only a
  light backstop: you must be a moderator of the staging guild to see it and to
  redeem it, and it is single-use and bound to the staging moderator, so a guessed
  or leaked token creates nothing. The endpoint and the token are off entirely
  unless `DESIGNER_HANDOFF_SECRET` is configured.

## Technical stack
- Language: TypeScript with discord.js (or Python with discord.py; pick one
  and stick with it, discord.js suggested for library maturity around buttons
  and slash commands).
- Database: SQLite via better-sqlite3 for v1. Schema kept portable so a move
  to Postgres is straightforward if multi-guild scale demands it.
- Scheduler: in-process interval tasks checking raffle transitions, expired
  claim windows, and activity pruning. On startup, reconcile anything missed
  while offline (transitions, pending draws, and lapsed claim windows).
- Hosting: small VPS or always-on container. The bot must run continuously to
  count messages; serverless is unsuitable.
- Private bot: "Public Bot" disabled in the developer portal so only the
  owner can invite it. The bot serves an allowlist of one or more guilds
  (`GUILD_IDS`, comma-separated; the legacy single-value `HOME_GUILD_ID` is
  still honored as a fallback). On startup and on guild join, it leaves any
  guild not on the allowlist. The allowlist may be provisioned ahead of time:
  the deploy-commands script registers slash commands only in allowlisted
  guilds the bot is a member of (skipping the rest), and the running bot
  registers them itself the moment it joins an allowlisted guild and, to catch
  joins that happened while it was offline, in every allowlisted guild it is in
  at startup — so moving it to a pre-listed server needs no redeploy, and
  deploy-commands is a manual escape hatch. Per-guild data is scoped by
  `guild_id`; a member's activity and win cooldown in one guild never affect
  another.
- Time handling: store everything in UTC; render in server-local time in
  announcements where possible (Discord timestamp markup <t:epoch:F> handles
  this automatically per viewer). Friendly schedule input in the wizard is
  interpreted in the guild's configured `timezone` (an IANA name); "now" means
  the current instant — as a start time the raffle opens on the first scheduler
  sweep after confirmation, and schedule validation allows a start up to 15
  minutes past so a typed "now" survives the remaining wizard steps. The offset is
  resolved for the *target* instant so a raffle scheduled across a DST boundary
  lands on the intended wall clock. With no timezone set, input is read as UTC.

## Edge cases and decisions to confirm
- Bot downtime: messages sent while offline are not counted. Acceptable for
  v1; note it in the audit channel if downtime exceeds some threshold.
- User leaves the server after entering: handled as a failsafe on the pulled
  winners, not the whole entrant list. At draw, each selected winner is checked
  against current guild membership and the blacklist; a winner who has left the
  server or been blacklisted since entering has their entry removed (logged),
  recorded in `raffles.draw_disqualified`, and excluded, and the draw re-runs
  from the same base seed with them excluded (verifiable exactly like a reroll,
  since the excluded ids are published). Selection runs over the frozen committed
  entrant list, so a later reroll reproduces the same indices even though the
  live entry list shrank. If every eligible winner is disqualified the raffle is
  drawn with no winner and logged as `no_eligible_winners` (distinct from the
  genuinely empty `no_entrants`). Only winners are checked, so this stays cheap
  regardless of entrant count. A non-winning entrant who left is harmless and
  left untouched.
- Ties between blacklist expiry and open raffles: expiry lifts the ban but
  does not restore removed entries.
- Editing activity requirements after entries exist: disallow; only the end time
  is editable while open. It may be corrected earlier or later (to fix a
  mis-scheduled close) but never before the raffle's start; entries already
  placed are kept. An end moved to at/before "now" simply closes the raffle on
  the scheduler's next tick.
- Winner selection when entrant count is 0: raffle marked drawn with no
  winner, logged.
- Draw succeeds but a post fails: the draw's database writes (wins, the `drawn`
  status, the audit_log row, and the revealed secret) all commit in one
  transaction *before* any Discord post, and posts are best-effort and never
  throw. So a failed announcement leaves the result recorded and verifiable but
  unpublished. A crash *before* the commit leaves the raffle `closed`, and the
  startup reconcile re-commits and (for auto raffles) re-draws it. A post that
  fails *after* the commit is recovered with `/raffle-mod announce <raffle>`, which
  re-publishes the winner announcement and audit result from the stored winners,
  seed, and secret without re-selecting — it draws no new winner and changes no
  state, so it is safe to run repeatedly.
- Multiple concurrent raffles per guild: supported; entry button binds to a
  specific raffle id.
- Rate limits: batch activity writes (in-memory counter flushed every N
  seconds) to keep database write volume low on busy servers.

## Out of scope for v1 (future ideas)
- Web dashboard for configuration and public audit viewing — a read-only,
  moderator-gated shape (with an eligibility simulator and a public draw
  verifier) is sketched in [dashboard.md](dashboard.md).
- drand integration if fallback commit-reveal is used first.
- Export of audit history as CSV/JSON via command.

## Testing
Framework: Vitest. Test suite must run with `npm test` and pass before merge.

Architecture rule that enables testing: core logic (eligibility, cooldowns,
window math, draw selection) is written as pure functions with no Discord
dependencies. The Discord layer only parses interactions, calls core
functions, and formats replies.

- Unit tests for eligibility: each check (open state, blacklist, creator,
  open-to-all short-circuit, role gates, account age, server tenure, cooldown
  (and its cooldown-free waiver), prior-winner bar, the activity gate — X messages and K distinct active days —
  duplicate entry) with passing and failing cases, including boundary values
  (exactly X messages, exactly K days, window edges at UTC midnight).
- Draw tests: deterministic given a seed (fixed seed in, same winner out),
  correct multi-winner iteration without duplicates, reroll re-selecting over
  the frozen committed list from the same base seed with disqualified ids
  excluded (including after a draw-time failsafe removal), zero-entrant case.
- Database tests against in-memory SQLite (better-sqlite3 `:memory:`),
  covering activity bucket writes and pruning, entry uniqueness, and audit
  log writes on every state change.
- Scheduler tests: raffle state transitions at start and end times,
  reconciliation of transitions missed during downtime.
- Regression rule: bug fixes include a test reproducing the bug.

## Legal note
Even free raffles can fall under prize promotion or lottery regulations
depending on jurisdiction and prize value. Verify local requirements before
launch.
