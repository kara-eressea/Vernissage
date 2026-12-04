import { describe, expect, it } from "vitest";
import {
  entryFailureMessage,
  entrySuccessMessage,
  raffleListMessage,
  statusMessage,
} from "../../src/discord/messages/entryReplies.js";
import type { EligibilityInput } from "../../src/core/types.js";

function input(overrides: Partial<EligibilityInput> = {}): EligibilityInput {
  return {
    status: "open",
    blacklisted: false,
    isCreator: false,
    openToAll: false,
    userRoleIds: [],
    requiredRoleId: null,
    excludedRoleId: null,
    userSnowflake: "1",
    minAccountAgeDays: null,
    minServerAgeDays: null,
    cooldownFree: false,
    cooldown: { cooldownDays: 7, cooldownCount: null },
    wins: [{ raffleId: 1, wonAt: "2026-07-01T00:00:00.000Z" }],
    rafflesSinceLastWin: 0,
    excludePriorWinners: false,
    hasPriorWin: false,
    reqMessages: 20,
    reqActiveDays: 0,
    reqDays: 14,
    raffleStart: "2026-07-10T12:00:00.000Z",
    joinedAt: null,
    dailyCounts: [{ day: "2026-07-05", count: 8 }],
    alreadyEntered: false,
    now: "2026-07-05T00:00:00.000Z",
    ...overrides,
  };
}

describe("entrySuccessMessage", () => {
  it("names the raffle", () => {
    expect(entrySuccessMessage("Big One")).toContain("Big One");
  });
});

describe("entryFailureMessage", () => {
  it("hides the blacklist behind a generic line when the guild opts in", () => {
    const specific = entryFailureMessage("blacklisted", input(), false);
    const generic = entryFailureMessage("blacklisted", input(), true);
    expect(specific.toLowerCase()).toContain("blacklisted");
    expect(generic.toLowerCase()).not.toContain("blacklisted");
  });

  it("keeps the activity shortfall vague — no gameable numbers", () => {
    const msg = entryFailureMessage("insufficient_activity", input(), false);
    expect(msg.toLowerCase()).toContain("active");
    // The message and active-day thresholds must never leak to members.
    expect(msg).not.toContain("20");
    expect(msg).not.toContain("8");
  });

  it("tells the member the activity window closed at the raffle's start", () => {
    // The copy must set expectations, not invite a futile burst of messages that
    // can't help this raffle (activity is always anchored to start).
    const msg = entryFailureMessage("insufficient_activity", input(), false);
    expect(msg.toLowerCase()).toContain("before it started");
    expect(msg.toLowerCase()).not.toContain("keep chatting");
  });

  it("describes the win cooldown", () => {
    const msg = entryFailureMessage("in_cooldown", input(), false);
    expect(msg.toLowerCase()).toContain("cooldown");
  });

  it("has a line for every reason", () => {
    for (const reason of [
      "not_open",
      "account_too_new",
      "too_new_to_server",
      "already_entered",
    ] as const) {
      expect(entryFailureMessage(reason, input(), false).length).toBeGreaterThan(0);
    }
  });
});

describe("statusMessage", () => {
  it("shows a vague activity state, cooldown, and entry state — no numbers", () => {
    // 8 messages in-window against a 20 requirement, an active cooldown, entered.
    const msg = statusMessage("Big One", input({ alreadyEntered: true }));
    expect(msg).toContain("Big One");
    expect(msg.toLowerCase()).toContain("activity");
    expect(msg).not.toContain("8/20");
    expect(msg).not.toContain("20");
    expect(msg.toLowerCase()).toContain("cooldown");
    expect(msg).toContain("already entered");
  });

  it("tells a cooling-down member that the cooldown doesn't apply to a cooldown-free raffle", () => {
    const msg = statusMessage(
      "Free",
      input({
        cooldownFree: true,
        wins: [{ raffleId: 1, wonAt: "2026-07-10T00:00:00.000Z" }],
      }),
    );
    expect(msg).toContain("Cooldown-free");
    expect(msg).not.toContain("⏳");
  });

  it("marks a blacklisted member", () => {
    const msg = statusMessage(null, input({ blacklisted: true }));
    expect(msg.toLowerCase()).toContain("blacklisted");
  });

  it("collapses to an open-to-everyone note", () => {
    const msg = statusMessage("Party", input({ openToAll: true }));
    expect(msg.toLowerCase()).toContain("open to everyone");
    expect(msg).not.toContain("Activity");
  });
});

describe("raffleListMessage", () => {
  it("labels open raffles with their close time and scheduled ones as upcoming", () => {
    const msg = raffleListMessage([
      { raffle_id: 1, name: "Open One", status: "open", starts_at: null, ends_at: "2026-08-01T00:00:00.000Z" },
      { raffle_id: 2, name: null, status: "scheduled", starts_at: "2026-08-05T00:00:00.000Z", ends_at: null },
    ]);
    expect(msg).toContain("Open One");
    expect(msg).toContain("closes");
    expect(msg).toContain("Raffle #2"); // null name falls back to the id
    expect(msg).toContain("opens");
  });
});
