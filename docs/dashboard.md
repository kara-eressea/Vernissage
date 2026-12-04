# Vernissage — Moderator Dashboard (design note)

**Status: partially built.** Sequencing step 1 (the read-only auth shell —
Discord login, guild/mod gating, the guild picker/switcher, and the home
overview), the Tier-1 eligibility simulator (step 3), and the draw-verification
page (step 2) are implemented under `src/web/`; the rest (history/trends, the
Designer) remains a forward-looking note, not shipped behaviour. The simulator
was built before the verifier at the maintainer's request. This document
captures the whole shape so the rest is ready to pick up. It deliberately stays
inside the project's existing values (auditable, fair, privacy-preserving) — see
[design.md](design.md) for those.

**What shipped in step 1, and where it refines this note.** The auth shell is a
separate process (`src/web/`, run with `npm run start:web`), zero new
dependencies (Node's `http`/`crypto`), opening the SQLite file read-only. Two
Tier-1 details refine what follows:
- **Scopes and authorization.** The OAuth flow uses `identify` **and** `guilds`
  (not `identify` alone): without the bot token the web process cannot read a
  member's roles, so it authorizes from the `guilds` scope's permission bits —
  allowlist ∩ (guild owner **or** Manage Server), the bootstrap tier of
  `isModerator`. This under-grants safely: a moderator whose only authority is
  the configured mod-role (no Manage Server) cannot sign in until the Tier-2
  member fetch closes the gap. Better to exclude a real moderator than admit a
  non-moderator.
- **Displayed name.** The isolated web process has no gateway, so it cannot read
  `guild.members.me.nickname` yet; in-guild screens fall back to "Tombola" (the
  user-facing name, never the "Vernissage" codename) until the bot persists its
  per-guild nickname for the dashboard to read. Guild-less screens still name no
  bot, as below.

## Why a dashboard at all

Two pressures point at a presentation layer rather than more configuration:

- **Config legibility.** The eligibility gate has grown a fair number of dials
  (message floor, distinct active days, window length, account age, server
  tenure, cooldowns, role gates, prior-winner bar). Each one is
  defensible on its own, but together they are hard to hold in your head. Past a
  point the right answer is a place to *see* what a set of values does, not
  another knob.
- **The auditable pitch.** The provably-fair draw is meant to be independently
  verifiable, but today that verification lives in raw audit-channel text. A web
  view can make "you can check this yourself" real instead of aspirational — for
  the server's own members (the verifier is gated to the raffle's guild, not
  public; see "beyond the simulator").

The through-line: the dashboard should make the existing system **legible**, not
add new behaviour to it.

## Guiding principles

1. **Read-only where it counts.** The dashboard never mutates *live* state —
   raffles, config, entries, wins. Every state change continues to flow through
   Discord slash commands, which already write the audit trail. This is not a
   limitation to work around — it is the design (see "Generate the command, don't
   run it" below). There is exactly one deliberate, contained exception, the
   Raffle Designer's handoff (see that section): it stages an *inert* proposal
   that does nothing until a moderator redeems it in Discord, and even that write
   is made by the bot, not the dashboard.
2. **Reuse the core, don't reimplement it.** Eligibility, cooldowns, window
   math, and the draw are already pure functions with no Discord or DB
   dependency. The dashboard calls the *same* functions the bot does, so a report
   can never drift from the real gate — the same rule that lets `/raffle
   eligible` exist.
3. **The audit log stays the single source of truth.** Because the dashboard
   makes no state changes, there is nothing new to audit and no second write path
   to keep consistent.

## Architecture sketch

- **A separate process, sharing the SQLite file read-only.** The bot "must run
  24/7 to count messages," so the dashboard should not be able to take the
  gateway down. Run it as its own process opening the same database in read-only
  mode (WAL mode allows concurrent readers alongside the bot's writes). A web bug
  then can't stop message counting, and a read-only connection sidesteps write
  contention entirely.
- **Auth: Discord OAuth2 for identity, existing logic for authorization.** The
  OAuth flow learns *who* the visitor is (`identify`) and *which servers they are
  in* (`guilds`). Moderator status mirrors the bot's `isModerator` decision
  (owner or Manage Server, scoped per guild); a signed session cookie carries the
  result. Tier-1 evaluates that from the `guilds` scope's permission bits so the
  web process needs no bot token — at the cost of not seeing the configured
  mod-role, which the Tier-2 member fetch restores (see the step-1 note above).
- **Server-rendered pages.** For a read-only tool, plain server-rendered HTML
  avoids a frontend build and a client-side API surface. A little client-side JS
  is worth it only where interactivity earns it (the simulator's live re-query,
  the verifier's in-browser hash check).
- **The displayed name follows the bot, per guild.** Rather than hardcode a
  product name, resolve the bot's nickname on the currently-selected guild
  (`guild.members.me.nickname`), falling back to the bot's global display name and
  then a static default. Because the dashboard is per-guild, its chrome then calls
  the bot exactly what that community calls it, and the member-facing surfaces
  (the entry-card preview, the verification page) show the same name
  members see — no "Tombola here, Vernissage there" special-casing. The guild-less
  moments (the login/landing screen, before a server is picked) name no bot at all
  — just "Moderator Dashboard" — which also keeps the internal codename off every
  surface: "Vernissage" appears only in this doc, never in the UI. This mostly
  moots the Tombola-vs-Vernissage question: the name is data, not a constant.

## The front door: login and a home overview

Before any tool, the dashboard needs a place to *arrive*. Two screens carry the
whole surface:

- **The login (unauthenticated).** A minimal front door: the title "Moderator
  Dashboard" (no bot name yet — no server is selected, so per the naming rule
  none is shown), a one-line "sign in with Discord" action, and nothing else. It
  requests only the `identify` scope. Everything past it is gated.
- **The guild picker.** A moderator may manage more than one allowlisted guild.
  After login, intersect the guilds they are in with the configured allowlist and
  the `ensureModerator` check; if exactly one qualifies, drop them straight into
  it, otherwise let them pick. The chosen guild lives in the session, and a
  **persistent server switcher** in the chrome lets them change it — this is the
  moment the displayed name resolves to that guild's bot nickname, so the whole
  UI rebrands to what the community calls the bot. A configured **support
  viewer** (see "Support viewers") sees every allowlisted guild in this list,
  each marked read-only.
- **The home overview.** The screen a moderator lands on once they are in a
  guild — the hub that orients them and routes to every tool, so no page is an
  orphan. It is pure presentation over data already stored, read-only like the
  rest:
  - **What's live now** — active and scheduled raffles at a glance (name, opens/
    closes, entries so far, draw mode), each linking to its detail/verification.
  - **The pool right now** — the eligible-member count under the guild's current
    defaults ("~48 of 213 eligible today"), computed from the same snapshot the
    simulator uses; a single number that tells a moderator whether it's a good
    week to run something.
  - **A recent-activity spark** — guild-wide message activity over the last few
    weeks from the daily buckets, so the health of the server is visible without
    opening the trends view.
  - **Navigation into the tools** — clear routes to the simulator, the Raffle
    Designer, raffle history, and the verifier, plus any config-health warnings
    (see "beyond the simulator") surfaced as gentle banners.

None of this adds behaviour: it reuses the snapshot, the daily counts, and the
raffle rows the bot already keeps. Its job is legibility and wayfinding — the
frame the rest of the dashboard hangs inside.

## The centrepiece: an eligibility simulator

The feature that motivated this note: let a moderator **play with the knobs and
immediately see who would be eligible, who would not, and why** — then carry the
chosen values back to Discord.

This is cheap because it is almost entirely built already. `/raffle-mod eligible` is
powered by `snapshotEligibleUsers` / `buildSnapshotInput`
(`src/core/eligibilitySnapshot.ts`), which enumerates candidates from the
`activity` table and runs the pure `checkEligibility` against a set of default
settings. The simulator is that same machinery with one substitution: **feed it
the values from a web form instead of the guild's stored defaults.**

**What shipped (Tier 1), and where it refines this note.** The simulator lives
at `/app/simulator`, driven by `simulateEligiblePool` in
`src/eligibility/service.ts` — a sibling of `computeEligiblePool` that shares the
same candidate-assembly and runs the same pure `checkEligibility`, so its
who/why can never drift from the real gate. Three details are worth recording
because they follow from the read-only, no-gateway architecture rather than the
design mock:
- **Re-runs are a GET round-trip, not client-side recompute.** The sliders form a
  `GET /app/simulator?...` request that the server re-renders; a small
  progressive-enhancement script auto-submits on release and updates the value
  labels. This keeps the eligibility logic *only* on the server (principle 2) —
  no second implementation in the browser to drift. It works with JS disabled via
  a "Run simulation" button.
- **The member table is keyed by user id, now labelled with a name.** The
  isolated web process still has no gateway or bot token, so it can't resolve
  names itself — but it reads the `members` name cache the bot writes (design.md
  "Member name cache"), so each row shows a **display name over the id** (falling
  back to the bare id for anyone the bot hasn't cached yet). Rows show the member,
  the in-window message and active-day counts, the pass/fail status, and the
  first failing reason. Account age would derive from the id snowflake with no
  fetch (not currently surfaced here).
- **The generated command uses the real option names.** It is built from the
  actual `/raffle-mod config set` options (`req-messages`, `req-days`,
  `req-active-days`, `min-account-age-days`, `cooldown-days`) so it pastes back
  verbatim — the design's shortened `min-age`/`cooldown` labels were mock-only.
  The count-based cooldown isn't a slider; it rides along from config unchanged
  and is omitted from the command (which only sets what the moderator tuned).

- **"Who."** The eligible/ineligible split is the snapshot's existing output.
- **"Why."** `checkEligibility` already returns a machine-readable reason for the
  first gate a candidate fails (`{ ok: false, reason: "insufficient_activity" }`,
  etc.). Rendering that as a reason column is nearly free.
- **Live tuning.** As the moderator changes a value, re-run the (pure, fast)
  check over the candidate set and update the table and an "N of M eligible"
  counter. No writes, no Discord round-trip.

### One small piece of genuinely new core logic

`checkEligibility` short-circuits on the first failed gate, so a rejected member
shows a single reason — correct for the entry flow (it mirrors what the member is
told), but a tuning tool often wants the *whole* picture ("this person fails
activity **and** is in cooldown") so the moderator can see everything a slider
move would need to clear. That is a modest, pure, testable companion to the
existing function: evaluate every gate without short-circuiting and return the
list of failures. It lives in core next to `checkEligibility` and is independently
unit-tested; the entry flow keeps using the short-circuiting version.

*Built*, as `explainEligibility` in `src/core/eligibility.ts`, alongside
`activityShortfall` (which of the two activity floors a member missed). The
simulator still shows the first-failing reason, matching the single-reason column
its design shows; the per-raffle eligibility report below uses the all-failures
version.

### Generate the command, don't run it

The dashboard already knows the values the moderator dialled in, so it can render
the **exact `/raffle-mod config set …` (or per-raffle wizard override) command** to
paste back into Discord — even the whole command, ready to copy.

This is the elegant part, not a compromise. The change still flows through the
normal audited command path, so:

- there is **no write surface** on the web app (no CSRF, no validation duplicated
  from the wizard, no web/bot write races, no risk of a web bug corrupting state);
- the **audit trail stays intact** — the config change is recorded exactly as if
  the moderator had typed it, because they did;
- the moderator gets the **UX of a visual editor** anyway.

To keep the generated commands from drifting, build them from the same option
definitions the real commands register, not a hand-maintained copy.

### Fidelity: be honest about what the simulator can and can't see

The simulator inherits the snapshot's known blind spots, and a moderator should
understand them rather than over-trust a green checkmark:

- It sees **only members who have sent a counted message** — candidates come from
  the `activity` table, so never-posted members are invisible.
- It cannot evaluate **server tenure** or **role gates** (no join dates or live
  roles without fetching guild members), so it *approximates* a tenure- or
  role-gated raffle. It is exact for activity, account age, cooldown, and
  blacklist.
- Its activity window **ends now** — there is no raffle start to anchor to — so
  it models "the last Y days" ending now, not the anchored-at-start window a real
  raffle uses.

Two tiers follow naturally:

- **Tier 1 (cheap, ship first): activity-centric reuse.** Exactly the snapshot,
  parameterised. High value, little new code.
- **Tier 2 (later): full fidelity via member fetch.** A backend holding the bot's
  token can fetch guild members to fill in roles and join dates, letting the
  simulator model role/tenure gates and even members with no message history.
  Costs a privileged intent and member pagination, so it is a deliberate add-on,
  not the starting point.

Because the simulator is a moderator-only, ephemeral read-out, it may show exact
numbers — the "never show the activity bar to members" rule governs
member-facing surfaces, and `/raffle-mod eligible` and `/raffle-mod config show` already
print these figures to moderators.

## Per-raffle eligibility: "why couldn't they enter?"

*Built* (`/app/eligibility`). The simulator answers "who would clear a bar I am
considering"; this answers the question moderators actually get asked — **"why
wasn't I eligible for that raffle?"** It takes one raffle, evaluates its *own*
stored settings against its *own* window (anchored at its start, exactly as the
entry gate does), and lists every member with their message count, active days,
status, and — for anyone blocked — **every** requirement they missed.

Three things make it different from the simulator:

- **The raffle's window, not "the last Y days ending now."** The report is
  anchored at the raffle's start like the real gate, so it stays truthful for a
  raffle that closed weeks ago. The 180-day activity retention is what makes that
  possible; under the old lookback-only pruning the days would already be gone.
- **Every failing gate, not the first.** `checkEligibility` short-circuits, which
  is right for the member-facing reply but unhelpful for a moderator explaining a
  decision. The new pure `explainEligibility` (a sibling in core, independently
  tested — the "one small piece of genuinely new core logic" sketched above)
  evaluates every gate and returns them all. The entry flow keeps using the
  short-circuiting version, and `reasons[0]` is guaranteed to equal what it would
  have said, so the two can never disagree.
- **Entry is a column, not a reason.** "Already entered" is reported beside the
  member rather than folded into their reasons, so an entrant's row still shows
  what would otherwise have blocked them. The header also counts members who
  were eligible and *didn't* enter — the raffle's unrealised reach.

The page reads whatever the gate reads. For a raffle whose measurement was frozen
when it opened (design.md "Eligibility locks at open") it shows those exact
figures and says so; for an older raffle still measured live it says that instead,
warning that same-day activity after the raffle opened may be included. Either
way the moderator view and the gate cannot disagree.

Wins and cooldowns are evaluated as of the raffle's start, so a win recorded
after the raffle never blocks a member retroactively. The blind spots are stated
on the page rather than hidden: candidates come from the activity table (plus
anyone who entered), role gates and tenure need a member fetch and so are not
applied, and the blacklist is only known as it stands now.

## One raffle, in full: the detail page

`/app/raffle?id=<n>` (`src/web/raffleDetail.ts`, `raffleDetailPage` in
`views.ts`) is the page you land on from a home card, a history row, the
eligibility report, or the verifier — everything one raffle knows about itself,
gated to the selected guild like every other `/app` page.

It shows the **settings the raffle actually applied**, and it is careful about
where each one came from, because that is a per-field fact rather than a blanket
rule. The **activity** bar is read straight off the raffle row with no
guild-default fallback — the gate reads `req_messages ?? 0`, so a null there is
*no floor*, not the server default, and the page says exactly that rather than
quietly printing the default beside it. The **cooldown** genuinely does fall back,
and is labelled "from the server default" when it did. **Account age** and
**server tenure** have had no per-raffle override since schema v15, and are
labelled server-wide policy.

It also surfaces two things that were stored but rendered nowhere: **entrants who
withdrew or were removed**, with their reason and the failsafe badge where the
draw dropped them (`listEntrants` filters removals out because it feeds the draw;
`listEntryRows` is the reporting counterpart), and **rerolled winners**, kept in
the record struck through rather than dropped, next to each standing winner's
claim state.

The eligibility half is not a second implementation: it calls
`evaluateRaffleEligibility` and presents it with the same
`buildRaffleEligibilityView` the standalone report uses, so the two pages cannot
disagree. The panel adds a **blocked-by-reason breakdown**, and that breakdown
splits the activity gate into its two floors — too few messages, too few active
days, or both. That distinction is the one moderators are actually asked about: a
member who clears the volume comfortably and fails only on spread reads "not
active enough" as a message-count problem, and one of them went looking for a
counting bug because of it.

**And it stops at the login.** Naming the binding floor to the *member* was
proposed and rejected (issue #34): it is a directly actionable hint for farming
the bar, where the same fact behind an authenticated moderator page is just an
answer. So the dashboard names the floor and the member-facing reply does not —
an instance of the general rule that this surface may show what chat must not.

**What it can and cannot see.** For a raffle whose measurement was frozen at open
(schema v19) the figures are the exact ones the gate judged, and the page says so.
For an older raffle they are recomputed now, and the page carries the warning —
including that the counted-activity table keeps only 180 days, so a raffle whose
window has since aged out will under-report. The blacklist is read as it stands
today, role gates cannot be checked without a member fetch, and members who never
posted and never entered are invisible. All of it is printed on the page.

## The Raffle Designer: compose, preview, hand off

The simulator tunes *config*; the Designer composes a *whole raffle* — name,
prize, description, schedule, eligibility, draw settings — on one screen, with
richer previews than Discord can offer, then hands the finished thing back to
Discord to create. It is the most human-friendly way to build a raffle: a visual
composer instead of a multi-step wizard, with everything visible at once.

### What shipped (Phase A: composer + previews)

The read-only half is built (`/app/designer`, `src/web/designer.ts` +
`designerPage`): the four-section composer (Basics, Schedule, Eligibility, Draw),
the live Discord-embed preview, and the live eligible-pool preview. The pool
preview reuses `simulateEligiblePool` verbatim via a JSON endpoint
(`/app/designer/pool`), so tuning the bar updates the histogram without a reload
(which would wipe the in-progress name/prize/schedule) and can never drift from
the real gate. Honest adaptations to how the bot actually stores a raffle:

- **Minimum account age is shown read-only**, not as a per-raffle dial — it is a
  server-wide default (`default_min_account_age_days`), so it can't be overridden
  per raffle. It is still fed into the pool math.
- **Description is a plain markdown textarea** (the bot stores a plain string;
  Discord renders the markdown). The mock's formatting toolbar was decorative.
- **"Save draft" is client-side** (`localStorage` autosave), because the web tier
  never writes; a refresh keeps the work, but nothing is persisted server-side.
- **Role gating** (`required_role_id`/`excluded_role_id`) is omitted in Phase A;
  the composer has no member/role data to populate a picker. Follow-up.
- A **Test-raffle toggle** (`is_test`) is included, which the wizard has and the
  mock lacked, and likewise a **Cooldown-free toggle** (`cooldown_free`; see
  design.md "Cooldown-free raffles"). The handoff treats a missing flag as off,
  so a staged spec or an already-open composer page from before it still works.
- The designer **assumes JavaScript** — it is an authoring tool, not a public
  trust surface like the verifier, so there is no no-JS fallback.

### What shipped (Phase B: the claim-token handoff)

The write-path half is built. "Create in Discord" POSTs the composed raffle to
`POST /app/designer/stage`, which forwards it (with the moderator + guild identity
from the session, under the shared secret) to the bot's authenticated handoff
listener (`src/handoff/server.ts`) — the web tier still writes nothing. The bot
re-validates via the shared `buildPendingSpec`/`validateDraft`, stages it in
`pending_raffles` under a friendly token (`src/core/friendlyToken.ts`), and audits
`pending_raffle_staged`. The dashboard shows the token in a modal; the moderator
runs `/raffle-mod from-design <token>`, and the Confirm button redeems it through the
shared `confirmAndSchedule` seam (`src/discord/raffleScheduling.ts`) that the
creation wizard's Confirm also uses. Enabled only when `DESIGNER_HANDOFF_SECRET`
is set on both processes; otherwise the button stays the Phase-A preview sandbox
and the bot opens no inbound socket. Full details in design.md "Raffle Designer
handoff".

### Stricter than the server default

When the composed dials sit above the guild default, a banner appears beside the
live pool preview naming the dial, both values, and how many fewer members would
qualify (design.md "Stricter than the default"). It shares the pure comparison
with the creation wizard, so the two surfaces cannot disagree about what counts as
stricter, and it reuses `simulateEligiblePool` for the pool figure rather than
counting anything itself.

Two notes on how it is built. The cheap pure comparison runs first and
short-circuits, so the second pool scan is only paid for when there is something
to warn about — the common case adds nothing to every debounced refresh. And the
sentence travels through the pool JSON as **plain text**, rendered into the banner
with `textContent`: the wizard's copy is the same sentence with Discord bold, via
a small `emphasis` seam in the shared core, so no markup ever crosses into the
page.

### The previews are the point

Because the entry-card formatter and the eligibility check are already pure
functions, the Designer can show, live as the moderator edits:

- **A real entry-card preview** — exactly what members will see in the announce
  channel, rendered by the same `announceFormat` code the bot posts, so the
  vague-activity subtext, prize line, schedule, and host all look real before
  anything is published.
- **An eligible-pool readout** — pipe the raffle's activity/cooldown settings
  straight into the simulator: "this raffle would open to ~48 of 213 members,"
  with the same distribution chart and reason breakdown. A moderator sees who the
  raffle would actually reach *before* opening it — something no Discord surface
  can show today.
- **Inline validation** — the wizard's existing per-step checks (end before
  start, X of 0, open-to-all combined with a role gate, …) run on the page, so
  mistakes surface while composing rather than step-by-step in the wizard.

These are strictly better than the current wizard preview, and they cost little:
they reuse the card formatter, the simulator, and the validation rules verbatim.

### The handoff problem, and the claim-token solution

Config was easy to carry back to Discord because it is one flat command. Raffle
creation is not: it is deliberately a *stateful wizard* (`/raffle-mod create` builds
a draft incrementally, with friendly timezone-aware schedule input and "nothing
published until you confirm"), and there is **no single command that fully
specifies a raffle**. Pasting ~18 options into one command would work
technically but throws away everything the wizard is *for*.

So the Designer carries the raffle across as a **claim token**, not a giant
command:

1. The moderator composes the raffle on the web and clicks "Create in Discord."
2. The dashboard asks the **bot** (not the database directly — see below) to
   stage the composed settings as a *pending raffle spec*, keyed by a short,
   unguessable, single-use token.
3. The dashboard shows a tiny command to run in the server, e.g.
   `/raffle-mod from-design gentle-harbor-4821`.
4. The bot, on that command, **re-authorizes** (is the caller a moderator in this
   guild?), **re-validates** the spec through the same wizard validation,
   **shows a confirmation summary** ("You're about to create *Summer Vinyl*,
   prize *A record*, opens *Fri 18:00*, eligible ~48 members — confirm?"), and
   only then creates the raffle and writes the audit row.

The token is a single-use credential — **not** a hash of the settings (a content
hash would be guessable and collision-prone). It is rendered as a **friendly
phrase** (`adjective-noun-NNNN`, e.g. `gentle-harbor-4821`) so it reads
aloud and pastes cleanly; its entropy is only a light backstop, because the real
security is that you must be a moderator of *that* guild to *see* the token in the
dashboard and a moderator of that guild to *redeem* it in Discord. It expires
(24h), is scoped to the guild and bound to the composing moderator (only they can
redeem it), and is consumed on redemption, so a stale, leaked, or already-used
token cannot quietly create a raffle.

### Why this stays faithful to the principles

This is the one place the dashboard reaches past pure read-only, and it is
carefully contained:

- **The staged spec is inert.** It sits in its own `pending_raffle` table and
  changes nothing a member, an entry, or the draw can see. Until a moderator
  redeems it in Discord, it is just a parked proposal; the worst a dashboard bug
  can do is leave unredeemed rows (pruned on a TTL, like other transient state).
- **The dashboard never writes the database directly.** The bot is the sole DB
  writer; the dashboard POSTs the spec to an authenticated endpoint on the bot,
  which performs the staging write. This keeps single-writer discipline (no
  two-process SQLite contention, no schema write-coupling) and means "the
  dashboard needs DB write access" is really "the dashboard calls one bot
  endpoint."
- **The trust boundary and the audit trail stay in Discord.** Authorization,
  validation, the human confirmation, and the audit row all happen at redemption,
  exactly as if the moderator had built the raffle in the wizard — because from
  the bot's side, they did. The dashboard proposes; Discord disposes.

### The honest cost

This is more moving parts than the simulator: a `pending_raffle` table, an
authenticated bot endpoint, a new `/raffle-mod from-design` command, token
lifecycle/pruning, and the redemption confirmation UX. The lighter alternative —
a Designer that only *previews* and then prefills `/raffle-mod create name: prize:`,
leaving the rest to the wizard — keeps the dashboard purely read-only but makes
the moderator re-enter most fields. The trade is **best-in-class UX with a
contained, bot-mediated write** versus **purest read-only with some double
entry**. Given the write is inert, funneled through the bot, and gated by a human
confirmation, the token handoff is the better build if the Designer is a priority.

Bonus: the same staging table backs "save this as a template" almost for free —
stage a spec and *don't* consume its token, so a moderator can reuse a proven
raffle setup instead of rebuilding it.

## Beyond the simulator — what else this surface unlocks

Once there is an authenticated read-only view over the same data and pure
functions, several things become cheap. Roughly ordered by value-for-effort, and
flagged by whether they lean on data we already store:

- **Activity distribution with the bar drawn on it (cheap; uses stored daily
  counts).** A histogram of members by message count over the window, with the
  candidate threshold drawn as a line: "set X = 10 and you cut the pool here."
  This is the single best answer to *"what number should I pick?"* — it turns
  guessing into reading. Pairs naturally with the simulator's live counter.
- **Activity trends over time (cheap).** We already keep daily buckets; plotting
  guild-wide activity, or the size of the eligible pool week over week, tells a
  moderator whether the server is warming up or cooling off before they schedule
  anything.
- **Raffle history and outcomes (cheap).** Past raffles, entrant counts, winners,
  rerolls, and how often winners actually claimed. A high unclaimed rate is a
  signal the claim window is too short — a tuning insight you can't see from a
  single raffle.

  **What shipped.** `/app/history` (`src/web/history.ts` for the view model,
  `historyPage` in `views.ts`) lists every finished raffle for the selected guild,
  newest first, 25 to a page, with an aggregate strip: raffles run, winners drawn,
  rerolls, cancellations, and the **forfeit rate** — prizes whose claim deadline
  ran out unclaimed, as a percentage of wins that required a claim at all. That
  denominator matters: a rate computed over raffles with no claim window would
  read "0% forfeited" and imply claims are working when none were ever asked for,
  so the figure is suppressed entirely until a claim window has been used. Two
  scope choices are on the page rather than silent — **cancelled raffles are
  included**, badged and winner-less ("what happened to that one?" is exactly what
  this page is for), and **test raffles are hidden**, with a line stating how many
  were left out. **Cooldown-free raffles are shown, marked** — their winners can
  enter the next raffle, and without the marker that would read as a broken
  cooldown. Entrant counts are the **committed** list (active entrants plus
  `draw_disqualified`), the same number the verifier hashes, so no raffle shows two
  different entrant counts on two pages. The page also lists **imported wins** —
  prizes recorded with `/raffle-mod record-win` for raffles this bot never ran
  (design.md "Imported wins"). They have no raffle to be a row of, but they gate
  cooldowns exactly like a drawn win, so leaving them off would make the page read
  as the whole record of who has won when it is not; a win since waived by
  `/raffle-mod reset` is shown struck through rather than dropped.
- **A fairness lens (cheap; uses the `wins` table).** Distribution of wins across
  members over time — has the same handful of people won repeatedly? This is the
  question a suspicious community actually asks, and the data to answer it is
  already there. Surfacing it pre-empts the "it's rigged" complaint the whole
  provably-fair scheme exists to defuse.
- **An audit timeline (cheap).** The audit log rendered as a browsable,
  filterable per-raffle timeline instead of a scroll of channel messages. A
  natural home for the CSV/JSON audit export listed as a future idea in
  design.md.

  **What shipped.** The per-raffle timeline is a panel on the raffle-detail page
  (below), not a page of its own. It reuses the audit channel's own sentences
  through a small renderer seam added to `src/core/auditFormat.ts`
  (`describeAuditEvent`): one switch, two surfaces — the channel renders mentions
  as Discord markup, the dashboard resolves them against the `members` name cache
  — so a new event type can never be described one way in chat and another on the
  web. The privacy rule the formatter enforces by construction (never a reason,
  never a count) therefore holds on both. Filtering and export are still open.
- **Config health checks (cheap).** Passive warnings the bot can't easily nag
  about in chat: no announce channel set, no counted channels configured, an
  activity window shorter than the distinct-days floor it requires, a cooldown
  longer than any raffle ever runs. Catch mis-config before a raffle, not after.
- **A draw-verification page (medium; the strongest trust win).** A read-only view
  of a finished raffle: the entrant-list hash, the revealed secret, the derived
  seed, the winners, and the check itself — `SHA-256(secret) == commitment`,
  `seed = SHA-256(hash + ":" + secret)` — recomputed **in the viewer's browser** so a
  green "verified" badge needs no trust in the operator. It is **gated, not
  public**: a private, single-server bot should not expose what raffles run on a
  server to the world, so this sits behind Discord login and is limited to that
  raffle's server (members of the guild, or mods only — a one-line choice on the
  auth gate). Gating costs nothing in trust: the provably-fair guarantee already
  lives in the audit channel, which members can read and recompute by hand; this
  page is the friendly UI over that same data, for the server's own people. What
  it gives up is *outside* third-party verification — a reasonable privacy trade
  for a private bot.

  **What shipped (step 2), and where it refines this note.** The verifier lives in
  `src/web/verify.ts` (the recompute) and `src/web/views.ts` (`verifyIndexPage` /
  `verifyPage` / `verifyUnavailablePage`), on the route `/app/verify` (index) and
  `/app/verify?raffle=<id>` (one draw), gated to the selected guild like every
  other `/app` page. `buildVerification` reconstructs the *frozen committed list*
  (active entrants + `draw_disqualified`, sorted) and re-derives the hash,
  commitment, seed, and winners with the **same pure core the draw used**
  (`hashEntrants`, `commitSecret`, `deriveSeed`, `selectWinners`), so the page
  can't drift from the real scheme. It then verifies the standing winners by
  reselecting with the failsafe-removed **and** any rerolled ids excluded — the
  same reconstruction `rerollWinner`/`reannounceDraw` use — so multi-winner,
  failsafe, and rerolled draws all verify, not just the single-winner happy path.
  The page also ships the public inputs as an inline JSON island and **recomputes
  the whole chain again in the browser with WebCrypto** (`crypto.subtle`), turning
  the on-device line green on agreement; with JS off (or on an insecure origin)
  the server-rendered verdict stands. Honest adaptations: the seed formula is
  shown with its **literal colon separator** — `SHA-256(hash + ":" + secret)`,
  the exact `deriveSeed` preimage, since the older `hash + secret` shorthand isn't
  reproducible (the audit result post and design.md were corrected to match). The
  design mock's animated spinner-reveal and floating demo-state switcher are
  dropped — the verdict is data, rendered once.

  **Names on top of ids.** Entrants and winners now show a **display name over
  the id**, resolved from the `members` name cache the bot writes (design.md
  "Member name cache") — so a layperson reads people, not snowflakes. The id
  stays visible because it is the value the hash is computed over; a member the
  bot has never cached falls back to the bare id. The eligibility simulator's
  member table reads the same cache.
- **Per-draft raffle dry-run (medium; needs Tier-2 member fetch).** The simulator
  aimed at a *specific* draft's real settings — role gates, tenure, prior-winner
  bar included — so a moderator can preview the actual pool a configured raffle
  would draw from before opening it.

A theme runs through these: the dashboard's best material is the data we are
*already* collecting for eligibility and auditing. It mostly needs presenting, not
gathering.

## Security and operations

Adding a dashboard turns the bot from an **outbound-only** worker (it dials
Discord and accepts nothing) into an **internet-facing service**. That shift is
the real cost, more than any single feature:

- TLS termination (a reverse proxy such as Caddy or nginx, or a platform that
  terminates it).
- OAuth client secret and redirect URI registered in the Discord developer
  portal; secrets kept out of the repo.
- Session security (encrypted, `HttpOnly`, `Secure` cookies), and basic rate
  limiting on the login and simulator endpoints.
- Process isolation as above, so the web surface can never take down message
  counting.

None of this is exotic, but it is a new operational posture and should be a
conscious decision, not a side effect of wanting nicer charts.

### Access is re-checked, not just granted

Sign-in resolves which allowlisted guilds a visitor manages, and originally that
answer was then trusted for the cookie's whole life — seven days. A moderator who
lost Manage Server, or was removed from the server outright, kept full read access
to that guild's raffles, entrants, member names and activity figures until their
session lapsed (issue #40). The dashboard is read-only, which caps the damage, but
it is also the surface with the most member data in one place, and losing
moderator status is exactly when that view should close.

Three changes, together:

- **Every `/app` request re-derives the answer** from Discord, through the same
  `selectManageableGuilds` the callback uses, and authorises against that rather
  than the cookie's copy (`src/web/access.ts`). It is one choke point in the
  router, ahead of the designer's POST as well as the read pages, so no route can
  forget it.
- **A five-minute per-user cache** keeps a page load from being a Discord round
  trip and keeps the per-token rate limit intact. That window is the residual
  exposure — minutes rather than days. Only successes and definite revocations are
  cached; a transient failure is never remembered.
- **The session lifetime dropped from 7 days to 12 hours**, which bounds the
  exposure if the re-check is ever switched off, and keeps every session shorter
  than the ~7-day Discord access token it carries — which is why there is **no
  refresh-token handling**: an expired token simply fails the re-check.

Two distinctions that matter more than they look:

- **A Discord outage fails the request, not the session.** A blip, a 5xx or a rate
  limit returns `unavailable`; the visitor sees a retry page and stays signed in.
  Only a definite rejection — Discord refuses the token, or they genuinely no
  longer manage the guild — ends the session. `TokenRejectedError` (401/403) is
  what separates the two. Logging every moderator out because Discord hiccuped
  would be its own outage.
- **The stale list is never a fallback.** If the check cannot run, the request
  fails. Serving the cookie's list on failure would reintroduce the exact gap
  being closed.

The cookie is now **encrypted** (AES-256-GCM, key derived from
`DASHBOARD_SESSION_SECRET`) rather than only signed, because it carries the
visitor's Discord access token. A signed cookie is tamper-proof but readable, and
a readable token turns cookie theft from "dashboard access until the session
expires" into "Discord identity and guild-list access for as long as the token
lives" — an escalation that outlives the session. GCM gives integrity and
confidentiality together, so the separate HMAC is gone.

Operationally:

- **`DASHBOARD_REVALIDATE=off`** disables the per-request check, falling back to
  trusting the session for its 12 hours. An escape hatch, not a tuning knob — it
  exists so a misbehaving check cannot lock every moderator out of the dashboard.
- **Rotating `DASHBOARD_SESSION_SECRET` signs everyone out immediately.** No
  outstanding cookie can be decrypted afterwards. This is the emergency lever when
  a session must die *now*, and it needs no code.
- The cookie format changed, so existing sessions end at deploy and everyone signs
  in once. That is the intended outcome of a change whose point is that stale
  sessions should not survive.

Still open: the dashboard admits only guild **owners** and holders of **Manage
Server**, not the configured `mod_role`, because the web tier has no bot token to
read roles with. A moderator whose only authority is that role passes the run-time gate on
`/raffle-mod` in chat (given command visibility, see
[commands.md](commands.md)) but cannot sign in here. Closing it is the Tier-2 member fetch, which
would also let the re-check consult the bot instead of Discord.

### Support viewers

The bot is now run for servers its operator does **not** moderate. When a
moderator there reports something odd — a member who says they were blocked, a
pool count that looks wrong — the operator had no way to see the data the report
is about: the only door into a guild's dashboard is Manage Server *in that
guild*, which is precisely what they don't have. Asking a moderator to relay
screenshots is a poor substitute for the eligibility report that would answer the
question outright.

So `DASHBOARD_SUPPORT_USER_IDS` — a comma-separated list of Discord user ids —
grants those users **sight of every allowlisted guild, and nothing else**:

- **Read, never act.** Every dashboard page is a read, so they all serve
  unchanged. The one route that reaches back into Discord is the Raffle
  Designer's handoff, and it refuses a guild the visitor doesn't moderate
  (`403 read_only`) as well as hiding the button. The web tier still writes
  nothing, so "read-only" here is one narrow gate, not a new permission model —
  and `/raffle-mod from-design` runs `ensureModerator` in Discord regardless, so a
  staged spec would be refused there too.
- **Visibly read-only.** The chrome carries a "Read-only" badge on every page of
  such a guild, the account block says "Support viewer" rather than "Moderator",
  and both the picker and the server switcher mark those entries. Someone holding
  two roles at once should never have to guess whose server is on screen.
- **Derived per request, like every other grant.** The list is applied in
  `selectViewableGuilds`, which the OAuth callback and the per-request re-check
  both call, so removing an id closes the door on the next uncached request
  rather than at the end of a session. The `viewOnly` flag travels in the
  (encrypted, tamper-proof) cookie but is re-derived from configuration every
  time the re-check runs.

  That revocation is the re-check's doing, so it is only as prompt as the
  re-check is. With `DASHBOARD_REVALIDATE=off` nothing re-derives the list, and a
  session minted while an id was listed keeps its sight of those guilds until the
  cookie expires — restarting the bot does not cut it short, since sessions
  survive a restart on the stored secret. The read-only gate itself still holds
  (the cookie's `viewOnly` flag is what the designer handoff refuses on), so what
  lingers is sight, not power. If you need a support grant gone *now* and the
  re-check is off, rotate `DASHBOARD_SESSION_SECRET`, which ends every session.
- **Moderated guilds stay first-class.** A support viewer who genuinely moderates
  one of the guilds gets full access there, unflagged, and it sorts to the top of
  their list — they land in their own server, not someone else's.

Two costs worth naming. It is a **standing** grant on member data across every
guild: it lives in the operator's own environment file, it should hold one or two
ids at most, and unsetting it is the whole revocation. And a guild the viewer is
not even a member of has no name to show — the OAuth `guilds` scope only
describes servers they are in, and there is no bot token here to look up the rest
— so those appear as `Server <id>` with no icon until the Tier-2 member fetch
gives the web tier a better source.

## Suggested sequencing

1. **Read-only auth shell + OAuth `identify` + guild/mod gating, landing on a
   home overview.** ✅ *Built.* The frame everything hangs on: the Discord-login
   front door, a guild-membership check, the `ensureModerator` check for mod-only
   pages, the per-guild server switcher, and the home overview moderators land on
   (live raffles, the current eligible-pool count, a recent-activity spark, and
   routes into the tools).
2. **Draw-verification page.** ✅ *Built* (`/app/verify`). High trust payoff,
   reuses the pure verification math; behind the shell (gated to the raffle's
   server), recomputed again in the browser. See the "What shipped (step 2)" note
   above.
3. **Eligibility simulator (Tier 1) + generate-the-command.** ✅ *Built*
   (`/app/simulator`). The feature that motivated this, and the cheapest
   high-leverage thing once the shell exists.
4. **Activity distribution / trends and raffle-history views.** Presentation over
   data we already keep. Largely ✅ *Built*: the per-raffle eligibility report
   (`/app/eligibility`), the raffle history (`/app/history`), and the raffle
   detail page with its audit timeline (`/app/raffle?id=<n>`). Still open: the
   activity **histogram with the bar drawn on it**, activity **trends over time**
   beyond the home spark, and the **fairness lens** (wins per member).
5. **Raffle Designer.** ✅ *Built* (`/app/designer`). The one feature that reaches
   past read-only, built after the read-only surface proved itself. Phase A: the
   visual composer with live entry-card and eligible-pool previews (read-only).
   Phase B: the claim-token handoff (staging table, bot endpoint,
   `/raffle-mod from-design`, redemption confirmation), enabled by
   `DESIGNER_HANDOFF_SECRET`.
6. **Tier-2 member fetch** (role/tenure fidelity, per-draft dry-run) and **audit
   export**, if and when they earn their keep.

## What this is deliberately not

- **Not a live write path.** The dashboard never edits config, raffles, entries,
  or wins from the web; the generate-the-command pattern gives the editing UX
  without the write surface. The Raffle Designer's handoff is the single, narrow
  exception — and even it does not mutate live state: it stages an *inert*
  proposal, via the bot, that a moderator must redeem (and confirm) in Discord.
  Any move beyond that — the dashboard mutating live state directly — would be a
  separate, carefully-scoped decision (CSRF, validation parity, audit writes,
  write-race handling).
- **Not a member-facing surface.** It is moderator-gated, so it may show exact
  activity numbers; nothing here relaxes the rule that members never see the bar.
- **Not anomaly detection.** Judging "this looks like farming" stays with
  moderators and the blacklist. The dashboard shows facts and lets a human
  decide.
