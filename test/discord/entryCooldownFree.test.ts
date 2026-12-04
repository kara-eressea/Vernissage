import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "better-sqlite3";
import { checkEligibility } from "../../src/core/eligibility.js";
import { openDb } from "../../src/db/index.js";
import { incrementActivity } from "../../src/db/repositories/activity.js";
import { getGuild } from "../../src/db/repositories/guilds.js";
import {
  createDraft,
  getRaffle,
  setStatus,
  updateRaffleFields,
  type RaffleFieldPatch,
} from "../../src/db/repositories/raffles.js";
import { addWin } from "../../src/db/repositories/wins.js";
import { gatherEligibilityInput } from "../../src/discord/entryFlow.js";

// The entry gate end to end, through the real DB reads, for cooldown-free
// raffles (design.md "Cooldown-free raffles"). The server has a 30-day, one-raffle
// default cooldown throughout, so every raffle below inherits it unless it is
// cooldown-free.

let db: Database;

beforeEach(() => {
  db = openDb(":memory:");
  db.prepare(
    `INSERT INTO guilds (guild_id, default_cooldown_days, default_cooldown_count, created_at)
     VALUES ('g1', 30, 1, '2026-07-01T00:00:00.000Z')`,
  ).run();
  // Everyone below is comfortably active, so only the cooldown is in play.
  for (const user of ["uA", "uB", "uC", "uD"]) {
    for (const day of ["2026-07-02", "2026-07-03", "2026-07-04"]) {
      incrementActivity(db, "g1", user, day, 5);
    }
  }
});

afterEach(() => {
  db.close();
});

function raffle(status: string, startsAt: string, patch: RaffleFieldPatch = {}): number {
  const id = createDraft(db, "g1", "mod", "2026-07-01T00:00:00.000Z");
  updateRaffleFields(db, id, {
    starts_at: startsAt,
    ends_at: "2026-08-30T00:00:00.000Z",
    req_messages: 10,
    req_days: 30,
    req_active_days: 3,
    ...patch,
  });
  setStatus(db, id, status as Parameters<typeof setStatus>[2]);
  return id;
}

function judge(raffleId: number, userId: string): ReturnType<typeof checkEligibility> {
  return checkEligibility(
    gatherEligibilityInput(db, {
      raffle: getRaffle(db, raffleId)!,
      guild: getGuild(db, "g1"),
      userId,
      userRoleIds: [],
      joinedAt: null,
      now: "2026-07-12T00:00:00.000Z",
    }),
  );
}

describe("a cooldown-free raffle's winners", () => {
  it("aren't barred from the next raffle — not by the cooldown, nor by a prior-winner bar", () => {
    // Three winners of a cooldown-free raffle, drawn on the 5th.
    const free = raffle("drawn", "2026-07-05T00:00:00.000Z", { cooldown_free: 1, winner_count: 3 });
    for (const user of ["uA", "uB", "uC"]) {
      addWin(db, free, user, "2026-07-05T12:00:00.000Z");
    }

    const next = raffle("open", "2026-07-10T00:00:00.000Z");
    const barsWinners = raffle("open", "2026-07-10T00:00:00.000Z", { exclude_prior_winners: 1 });

    for (const user of ["uA", "uB", "uC"]) {
      expect(judge(next, user)).toEqual({ ok: true });
      expect(judge(barsWinners, user)).toEqual({ ok: true });
    }
  });

  it("are still gated by a win from a normal raffle", () => {
    const free = raffle("drawn", "2026-07-05T00:00:00.000Z", { cooldown_free: 1 });
    const normal = raffle("drawn", "2026-07-06T00:00:00.000Z");
    addWin(db, free, "uA", "2026-07-05T12:00:00.000Z");
    addWin(db, normal, "uA", "2026-07-06T12:00:00.000Z");

    const next = raffle("open", "2026-07-10T00:00:00.000Z");
    expect(judge(next, "uA")).toEqual({ ok: false, reason: "in_cooldown" });
  });
});

describe("entering a cooldown-free raffle", () => {
  it("is open to a member who is cooling down from a normal win", () => {
    const normal = raffle("drawn", "2026-07-05T00:00:00.000Z");
    addWin(db, normal, "uD", "2026-07-05T12:00:00.000Z");

    const free = raffle("open", "2026-07-10T00:00:00.000Z", { cooldown_free: 1 });
    const regular = raffle("open", "2026-07-10T00:00:00.000Z");

    expect(judge(free, "uD")).toEqual({ ok: true });
    expect(judge(regular, "uD")).toEqual({ ok: false, reason: "in_cooldown" });
  });

  it("still applies the activity requirement", () => {
    const free = raffle("open", "2026-07-10T00:00:00.000Z", {
      cooldown_free: 1,
      req_messages: 100,
    });
    expect(judge(free, "uA")).toEqual({ ok: false, reason: "insufficient_activity" });
  });

  it("does not count as a raffle skipped toward a count-based cooldown", () => {
    // uD won a normal raffle; the server's one-raffle count cooldown means they
    // must sit one out. A drawn cooldown-free raffle (which they could have
    // entered) doesn't serve that sentence, so the count is still unmet. The
    // time mode is switched off on the raffle they try next, to isolate the count.
    const normal = raffle("drawn", "2026-07-05T00:00:00.000Z");
    addWin(db, normal, "uD", "2026-07-05T12:00:00.000Z");
    raffle("drawn", "2026-07-07T00:00:00.000Z", { cooldown_free: 1 });

    const next = raffle("open", "2026-07-10T00:00:00.000Z", { cooldown_days: 0 });
    expect(judge(next, "uD")).toEqual({ ok: false, reason: "in_cooldown" });

    // A real raffle drawn in between does serve it.
    raffle("drawn", "2026-07-08T00:00:00.000Z");
    expect(judge(next, "uD")).toEqual({ ok: true });
  });
});
