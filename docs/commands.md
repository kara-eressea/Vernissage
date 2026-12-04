# Vernissage — Command reference

Every command Vernissage exposes, with its options and worked examples. This is
the "how to use it" companion to [design.md](design.md); the "why it behaves this
way" rules — the eligibility order, the draw scheme, cooldown and test/reset
semantics — live there, and each command below links to the relevant section.

Functionality hangs off two commands, split by audience: **`/raffle`** is what
members do, **`/raffle-mod`** is what moderators do. Options are shown as
`<required>` and `[optional]`. After changing the command surface, run
`npm run deploy-commands` to re-register (guild commands update instantly).
Moving the bot between allowlisted servers needs no re-run: it registers its
commands itself when it joins an allowlisted guild and reconciles at startup.

**Permissions.** `/raffle` is open to everyone. `/raffle-mod` requires the
Manage Server permission, so Discord hides the whole command — and with it the
list of what moderators can do — from ordinary members; it is additionally gated
at run time by the configured mod role, see
[`/raffle-mod config set`](#raffle-mod-config-set).

**Picking a raffle.** Every option that takes a raffle id offers a list as you
type it — `#42 · Vinyl giveaway (open)` — so nobody needs to know the number.
Type part of the name or the id and it narrows. Each command offers only the
raffles it can act on: `/raffle withdraw` lists the ones you have entered,
`/raffle claim` the prizes you have not claimed, `/raffle-mod draw` the closed
ones. The id is still typeable by hand, and the list is a convenience only —
every command re-checks the raffle when you submit.

The two gates are set in different places and can disagree. A mod role *without*
Manage Server passes the run-time gate but will not see `/raffle-mod` in the
picker. Either give that role Manage Server, or grant it the command directly in
**Server Settings → Integrations → Tombola**. Replies noted as *ephemeral* are
visible only to the member who ran the command.

---

## User commands

### `/raffle enter [raffle]`
Enter an open raffle. The same thing the **Enter** button on the raffle
announcement does. `raffle` picks which raffle, needed only when more than one
is open at once. Eligibility is checked at entry time and, on failure, the
reply tells you exactly which gate you missed (see
[Entry flow](design.md#entry-flow)). Ephemeral.

```
/raffle enter
/raffle enter raffle:42
```

### `/raffle withdraw [raffle]`
Withdraw your own entry from an open raffle. The withdrawal is logged, the
raffle's entry count updates, and you can re-enter at any time while the raffle
is still open (re-entry is re-checked against all
[eligibility rules](design.md#entry-flow)). `raffle` is only needed when more
than one raffle is open. Ephemeral.

```
/raffle withdraw
/raffle withdraw raffle:42
```

### `/raffle status [raffle]`
Show your own standing for a raffle: activity progress toward the requirement,
any win cooldown, and whether you have entered. Ephemeral.

```
/raffle status raffle:42
```

### `/raffle list`
List the raffles that are open now or scheduled to open soon.

### `/raffle claim [raffle]`
Claim a prize you won in a raffle that has a claim window, before its deadline.
If you miss the deadline the slot is re-drawn to someone else (see
[Winner claim window](design.md#winner-claim-window)). `raffle` is only needed if
you have an unclaimed win in more than one. Ephemeral.

```
/raffle claim raffle:42
```

---

## Moderator commands

### `/raffle-mod create [name] [prize]`
Open the guided creation wizard (walkthrough [below](#the-creation-wizard)).
`name` and `prize` optionally prefill the first step for power users; everything
else is set in the wizard.

```
/raffle-mod create
/raffle-mod create name:"Summer Vinyl Giveaway" prize:"A record of your choice"
```

### `/raffle-mod edit <raffle>`
Reopen the wizard on a draft or scheduled raffle to change any setting. On an
**open** raffle only the end time may change — moved earlier or later to fix a
mis-scheduled close, but never before the raffle's start — and the change is
audit-logged. Drawn or later raffles cannot be edited.

```
/raffle-mod edit raffle:42
```

### `/raffle-mod cancel <raffle> <reason>`
Cancel a raffle before it is drawn (any of draft, scheduled, open, or closed).
The reason is logged.

```
/raffle-mod cancel raffle:42 reason:"Prize fell through"
```

### `/raffle-mod from-design <token>`
Create a raffle from a code produced by the moderator **dashboard's Raffle
Designer**. Compose the raffle visually on the web, click "Create in Discord", and
the dashboard hands you a short code (e.g. `gentle-harbor-4821`). Running the
command shows a summary and a **Confirm** button; only on confirm is the raffle
created and scheduled — exactly as if you'd built it in the wizard. Nothing is
published until you confirm.

The code is single-use, expires after 24 hours, and only the moderator who
composed it can redeem it (see design.md "Raffle Designer handoff"). This command
appears only when the handoff is enabled on the deployment.

```
/raffle-mod from-design token:gentle-harbor-4821
```

### `/raffle-mod draw <raffle>`
Draw a closed raffle now. Needed for raffles set to manual draw, or to force one
that has not auto-drawn yet. Idempotent — an already-drawn raffle reports so. The
selection and its verification data are published per the
[provably-fair scheme](design.md#provably-fair-draw).

```
/raffle-mod draw raffle:42
```

### `/raffle-mod announce <raffle>`
Re-post an already-drawn raffle's public winner announcement and audit result
from stored data. Use it if the draw itself succeeded but a Discord post failed
to go out (posts are best-effort, so a failure is silent). It re-selects nothing
— the same winners, seed, and secret are re-published and the entry card's winner
line is refreshed. Idempotent and state-free, so it is safe to run more than once;
it never re-draws, extends a claim window, or changes who won. Only valid on a
`drawn` raffle (for one not yet drawn, use `/raffle-mod draw`).

```
/raffle-mod announce raffle:42
```

### `/raffle-mod reroll <raffle> <winner> <reason>`
Replace a disqualified winner. The replacement is re-selected from the *same*
base seed with the disqualified winner excluded, so it stays verifiable from
public data (see [Reroll semantics](design.md#provably-fair-draw)). The reason is
kept in the audit log (mod-only), not published.

```
/raffle-mod reroll raffle:42 winner:@alice reason:"Duplicate account"
```

### `/raffle-mod ban <user> [duration] [reason]`
Blacklist a user from raffles. `duration` accepts values like `30m`, `24h`,
`7d`, `2w`; leave it blank for a permanent ban. Banning a user who has an active
entry in an open raffle removes that entry (logged). The reason is mod-only.

```
/raffle-mod ban user:@spammer duration:7d reason:"Raffle spam"
/raffle-mod ban user:@spammer
```

### `/raffle-mod unban <user>`
Lift a user's blacklist. Does **not** restore entries removed by the ban.

```
/raffle-mod unban user:@spammer
```

### `/raffle-mod banlist`
List the server's current blacklist, with each ban's expiry and mod-only reason.
Ephemeral.

### `/raffle-mod remove-entry <user> [raffle]`
Withdraw a member's entry from an open raffle **for** them — the help path for
someone who wants out but cannot work out how. Identical in effect to that member
running [`/raffle withdraw`](#raffle-withdraw-raffle): the entry is soft-removed,
the count updates, and **they may re-enter** while the raffle stays open. To keep
someone out, use [`/raffle-mod ban`](#raffle-mod-ban-user-duration-reason)
instead. `raffle` is only needed when more than one raffle is open; the command
never guesses between several. The member is not notified, so tell them it is
done. Logged as an assisted withdrawal naming both the moderator and the member,
never as a removal. Ephemeral.

```
/raffle-mod remove-entry user:@member
/raffle-mod remove-entry user:@member raffle:42
```

### `/raffle-mod record-win <user> <won-at> [note]`
Record a prize a member won **outside this bot** — before it was installed, or in
an event run some other way — so it counts toward their win cooldown. The
migration path when a server adopts the bot with a raffle history already behind
it. Ephemeral. Full semantics: [Imported wins](design.md#imported-wins).

- `won-at` takes the same friendly forms as the scheduling options
  (`2026-06-15`, `3 weeks ago`, `2026-06-15 20:00`), read in the server's
  configured timezone. A date in the future is refused — the cooldown is measured
  from the date you give, so a future one would push it further out the later it is.
- `note` is what they won it in. It is for moderators: stored, shown on the
  dashboard's history page, and **never posted publicly** — the audit-channel line
  says who and when, not the note.
- The reply states the cooldown the import actually produced, computed from the
  **server defaults**; a raffle that sets its own cooldown will differ.

An imported win gates the time cooldown, the count cooldown, and the
prior-winner bar, exactly like a raffle drawn here. It is not a raffle: it never
appears in the verifier or the raffle history, and it never advances anyone
else's count-based cooldown.

One member per command; run it again for the next. Undo with
`/raffle-mod reset <user> cooldown`.

```
/raffle-mod record-win user:@alice won-at:2026-06-15
/raffle-mod record-win user:@alice won-at:"3 weeks ago" note:"Summer art contest"
```

### `/raffle-mod reset <user> <scope>`
Reset one member's raffle standing in this server when something goes wrong — a
mis-run test that awarded a real cooldown, a spam wave that inflated someone's
counts, a win that should not have gated re-entry. Always scoped to one member in
one server; it never touches anyone else. Full semantics:
[Resetting eligibility](design.md#resetting-eligibility).

`scope` is one of:
- **cooldown** — waive the member's still-gating wins, lifting both their win
  cooldown and the prior-winner bar. Win/claim records are preserved. Wins added
  with `/raffle-mod record-win` are waived too.
- **activity** — delete the member's counted-message history (and drop any counts
  still buffered in memory, so a flush can't bring them back).
- **all** — both.

It does not lift a blacklist (use `/raffle-mod unban`) or remove active entries.

```
/raffle-mod reset user:@alice scope:cooldown
/raffle-mod reset user:@alice scope:all
```

### `/raffle-mod eligible`
Show how many members — and which ones — would be eligible right now under the
server's **default** entry settings, with no raffle running. A standing view of
the pool a new raffle would draw from, useful for sanity-checking the defaults
before opening one. Ephemeral. Full semantics:
[Listing the eligible pool](design.md#listing-the-eligible-pool).

It reuses the real entry gate, so it agrees with what members would actually
hit — with these limits, because there is no raffle to read from:
- It finds candidates from counted activity, so it needs a default activity
  requirement (`req-messages` / `req-days`); set one first if you haven't. It
  cannot see members who have never sent a counted message.
- It applies the guild-wide bars it can measure from stored data — the activity
  requirement (messages **and** distinct active days), minimum account age, and
  win cooldown — over the activity window ending now. The **server-tenure** floor is
  skipped (no member join dates without a live fetch), and the per-raffle gates
  (role gates, prior-winner bar, open-to-everyone) have no server default, so a
  specific raffle may narrow — or widen — the pool further.

```
/raffle-mod eligible
```

---

## Server configuration

`/raffle-mod config` holds the per-server defaults and message-counting rules. All
replies are ephemeral.

### `/raffle-mod config show`
Show the current configuration: audit and announce channels, mod role, hourly
cap, default cooldown, default minimum account age, default minimum time in the
server, default activity requirement (messages, active days, and window),
timezone, blacklist-message style, and the counted-channel rules with their
resulting precedence. If audit-channel posts have been failing (e.g.
the bot's access was revoked after the channel was set), the audit-channel line
carries a warning with the time the failures started.

### `/raffle-mod config set`
Set one or more server defaults in a single call. All options are optional; pass
only what you want to change.

| Option | Meaning |
| --- | --- |
| `audit-channel` | Channel that receives the audit-log mirror. |
| `announce-channel` | Default channel raffles announce in (a raffle can override). |
| `mod-role` | Role allowed to manage raffles (in addition to Manage Server). |
| `hourly-cap` | Max counted messages per member per hour (anti-spam). |
| `cooldown-days` | Default days a winner waits before re-entering. |
| `cooldown-count` | Default number of raffles a winner must skip. |
| `min-account-age-days` | Default minimum Discord account age to enter (server-wide). |
| `min-server-age-days` | Default minimum time in the server before entering — a tenure lockout for brand-new joiners (server-wide). |
| `req-messages` | Default messages required to enter (X). |
| `req-days` | Default activity window in days (Y). |
| `req-active-days` | Default separate active days required within the window (K) — a burst-resistant floor; 0 = no spread requirement. |
| `timezone` | IANA timezone for friendly schedule input, e.g. `Europe/Copenhagen`. |
| `blacklist-generic-message` | Show blacklisted members a generic failure instead of "blacklisted". |
| `clear` | Unset a single setting back to its default (choose which). |

The `audit-channel` and `announce-channel` options are checked before saving:
if the bot lacks **View Channel** or **Send Messages** in the chosen channel
(e.g. a private channel it hasn't been granted), the setting is rejected with
an explanation instead of failing silently at post time.

```
/raffle-mod config set audit-channel:#raffle-log mod-role:@Mods
/raffle-mod config set req-messages:20 req-days:14 req-active-days:3 timezone:Europe/Copenhagen
/raffle-mod config set min-server-age-days:14
/raffle-mod config set clear:"hourly cap"
```

### `/raffle-mod config channels <action> [channel]`
Manage which channels' messages count toward activity. `action` is one of
`include`, `exclude`, `clear`, or `list`. The include/exclude/clear actions each
act on one channel and are run repeatedly to build up a multi-channel set; `list`
takes no channel and shows every rule.

Counting precedence (also shown by `list`): an **exclude** always wins; if any
**includes** exist they form an allowlist (only those channels count); otherwise
every channel counts.

Rules cover **threads too**: a thread's messages count under the channel it hangs
from, so one rule on `#general` governs every thread in it (forum posts count
under their forum channel). Threads are kept out of the channel picker for that
reason; if one is chosen anyway the rule is stored on its parent and the reply
says so. See [design.md](design.md#key-constraint-message-counting).

> `channels` is a single subcommand with an `action` option rather than
> `channels include …` as separate subcommands, because Discord caps command
> nesting at command → group → subcommand and `config` already uses the group
> level.

```
/raffle-mod config channels action:exclude channel:#bot-commands
/raffle-mod config channels action:include channel:#general
/raffle-mod config channels action:include channel:#music
/raffle-mod config channels action:list
/raffle-mod config channels action:clear channel:#general
```

---

## The creation wizard

`/raffle-mod create` opens a guided, mostly button-and-menu-driven wizard — the
primary way mods build raffles. It is designed for non-technical users: no
options to memorize, sensible defaults from the server config, plain-language
labels, and **nothing is published until the final confirmation**. The design
rationale (drafts, restart safety) is in
[design.md](design.md#raffle-creation-wizard-design).

The flow (all on one ephemeral message that updates in place):

1. **Basics** — name, prize, and an optional description.
2. **Schedule** — start and end time. Friendly input like `now`, `tomorrow
   20:00`, or `in 3 days` is parsed to UTC and echoed back as Discord timestamp
   markup, so you see it in your own timezone before confirming (interpreted in
   the server's configured `timezone`). A start of `now` opens the raffle on
   the first scheduler sweep after you confirm.
3. **Eligibility** — an **Open to everyone?** toggle via a menu, plus a modal for
   X messages / Y days / K separate active days. "Open
   to everyone" waives every requirement (see
   [Entry flow](design.md#entry-flow)) and can't be combined with a role gate.
   Minimum account age and server tenure are **server-wide** settings (in
   `/raffle-mod config set`), not per-raffle. A **More restrictions…** sub-screen
   holds the optional per-raffle gates: bar prior winners, and require or exclude
   a role.

   If any activity number is **above the server default**, the step shows an
   advisory naming the dial, both values, and roughly how many fewer members
   would qualify — e.g. *"asks for 5 active days (server default: 3). About 5
   fewer members would qualify (48 → 43)"*. It is advisory only and never blocks
   the raffle; a looser raffle shows nothing. See
   [Stricter than the default](design.md#stricter-than-the-default).
4. **Draw** — winner count, draw mode (auto at close or manual), cooldown
   override, an optional claim window in hours, a **test-mode** toggle
   (default off — see [Test raffles](design.md#test-raffles)), and a **Win
   cooldown** select: *applies* (the default) or *cooldown-free* — members on a
   cooldown can enter, and winning starts no cooldown; every other requirement
   still applies (see [Cooldown-free raffles](design.md#cooldown-free-raffles)).
5. **Summary** — every setting in plain language (for example, "To enter, members
   must have sent at least 20 messages on at least 3 different days in the 14
   days before the raffle starts"), with buttons: **Confirm & schedule**, **Edit
   a step**, **Save as draft**, **Cancel**. The stricter-than-default advisory
   repeats here, so it is seen once more before anything is published.

Useful behaviors:
- The raffle exists as a **draft** from step 1, so an abandoned wizard loses
  nothing — resume it any time with `/raffle-mod edit`.
- Each of steps 3 and 4 has a **Use defaults** button that fills the still-unset
  fields from the server config.
- A bot restart mid-wizard does not lose progress; the wizard resumes at the
  right step.

## Recipes

Worked setups for common situations. All values are starting points — watch a
raffle or two and adjust.

### First-time setup for a small server

For a server of ~200 members with ~40 active in a week, running monthly
raffles, where the goal is keeping out lurkers and members who only join for
raffles:

```
/raffle-mod config set audit-channel:#raffle-log announce-channel:#raffles mod-role:@Mods
/raffle-mod config set req-messages:10 req-days:14 req-active-days:3 min-account-age-days:30 min-server-age-days:14 hourly-cap:10 cooldown-count:1
/raffle-mod config channels action:exclude channel:#bot-spam
```

- **Activity 10 messages across 3 days / 14-day window**: a low bar on purpose —
  it filters, it doesn't rank. The **3 separate days** matter more than the
  count: they're what stop a one-off greeting burst from qualifying a member who
  then goes quiet. A casual-but-real member chatting a few times a week passes;
  pure lurkers and prize tourists don't. If it excludes people you consider
  active, lower `req-active-days` first, then `req-messages`, before widening
  `req-days`.
- **Account age 30 days**: blocks throwaway/alt accounts; inconveniences nobody
  legitimate.
- **Server tenure 14 days**: closes the join-for-the-raffle path — a brand-new
  member can't enter until they've been around two weeks. Pair it with the
  active-days floor and a newcomer earns eligibility by actually taking part,
  not just by showing up. For a specific one-off "everyone welcome" raffle, use
  the wizard's **Open to everyone** toggle instead of lowering these.
- **Hourly cap 10**: no real member sustains 10 counted messages an hour; it
  makes farming the (unpublished) activity bar slow.
- **Cooldown: sit out 1 raffle** rather than a day count — self-adjusting for a
  monthly cadence, and with a small eligible pool a longer cooldown thins the
  field fast.
- **Exclude bot/spam channels** from counting so measured activity is real
  conversation.

With ~40 weekly actives, expect roughly 20–35 eligible entrants; far fewer
means the bar is too high for your crowd.

### A casual raffle that doesn't use up anyone's eligibility

For a low-key giveaway — say three winners of a small prize — where recent
winners should be able to join and the winners shouldn't be shut out of the next
regular raffle, pick **Win cooldown: cooldown-free** in the wizard's **Draw**
step (or the **Cooldown-free** toggle in the dashboard's Raffle Designer). Leaving
the cooldown fields blank is *not* the same thing: blank means the server
default, and the cooldown that applies is always the one on the raffle being
entered, not the one that was won. Notes:

- Every other requirement — activity, account age, tenure, roles, the blacklist —
  still applies. So does **Past winners: barred**, if you also set it.
- The entry card, `/raffle status`, and the winner announcement all say the raffle
  is cooldown-free, and the dashboard history marks it, so no one mistakes a
  winner entering the next raffle for a broken cooldown.
- Already drew a normal raffle you meant to be cooldown-free? Run
  `/raffle-mod reset <user> cooldown` for each winner instead.

See [Cooldown-free raffles](design.md#cooldown-free-raffles).

### A special raffle: no recent winners

For a bigger prize where anyone who has won in the last six months should sit
out, override the cooldown on that one raffle in the wizard's **Draw** step
("Set winners & cooldown" → Winner cooldown in days: `180`). The raffle-level
value replaces the server default for that raffle only — it does not stack —
and your regular raffles are unaffected. Notes:

- Test-raffle wins, cooldown-free-raffle wins, and wins waived via
  `/raffle-mod reset` don't count against the cooldown.
- The entry message states the cooldown plainly (it is not gameable, unlike
  the activity numbers, which are never published — see
  [design.md](design.md#raffle-lifecycle)).
- For the harder rule — never won here, ever — use **More restrictions… →
  Past winners: barred** (`exclude_prior_winners`) instead; it ignores time
  entirely.
