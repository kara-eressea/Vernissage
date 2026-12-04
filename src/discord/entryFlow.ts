/**
 * Entry orchestration.
 *
 * The single code path shared by the Enter button and `/raffle enter`: gather
 * every `EligibilityInput` field from the repositories, run the pure
 * `checkEligibility`, and on success record the entry + audit row atomically,
 * then mirror it to the audit channel. Also posts a raffle's entry message (with
 * the Enter button) when it opens. All rules live in core; this only gathers,
 * calls, and persists.
 */

import type { Database } from "better-sqlite3";
import { AUDIT_EVENTS } from "../core/auditEvents.js";
import {
  resolveAnnounceChannelId,
  formatEntryMessage,
  type EntryMessageInput,
  type EntryMessagePhase,
} from "../core/announceFormat.js";
import { checkEligibility } from "../core/eligibility.js";
import { resolveEntrySettings } from "../core/settings.js";
import { activityWindow } from "../core/time.js";
import type { EligibilityInput, EligibilityResult } from "../core/types.js";
import { writeAudit } from "../db/repositories/audit.js";
import {
  getFrozenActivity,
  hasActivitySnapshot,
} from "../db/repositories/activitySnapshot.js";
import { getCountsInWindow } from "../db/repositories/activity.js";
import { isBlacklisted } from "../db/repositories/blacklist.js";
import { addEntry, hasEntry, listEntrants } from "../db/repositories/entries.js";
import type { GuildRow } from "../db/repositories/guilds.js";
import { getGuild } from "../db/repositories/guilds.js";
import {
  countRafflesSince,
  getRaffle,
  updateRaffleFields,
  type RaffleRow,
} from "../db/repositories/raffles.js";
import { getUserWins } from "../db/repositories/wins.js";
import { buildEnterRow } from "./components/enterButton.js";
import type { Notifier } from "./notifier.js";

/** Everything the entry path needs that the Discord layer supplies. */
export interface EntryContext {
  raffle: RaffleRow;
  guild: GuildRow | undefined;
  userId: string;
  /** Role ids the member currently holds, for the role gates. */
  userRoleIds: string[];
  /** When the user joined the guild (UTC ISO), or null if unknown. */
  joinedAt: string | null;
  now: string;
}

/** Build the full eligibility input for a member's entry attempt. */
export function gatherEligibilityInput(db: Database, ctx: EntryContext): EligibilityInput {
  const { raffle, guild, userId, now } = ctx;
  const settings = resolveEntrySettings(raffle, {
    default_min_account_age_days: guild?.default_min_account_age_days ?? null,
    default_min_server_age_days: guild?.default_min_server_age_days ?? null,
    default_cooldown_days: guild?.default_cooldown_days ?? null,
    default_cooldown_count: guild?.default_cooldown_count ?? null,
  });

  const wins = getUserWins(db, raffle.guild_id, userId);
  const latestWonAt = wins.reduce<string | null>(
    (latest, w) => (latest === null || w.wonAt > latest ? w.wonAt : latest),
    null,
  );
  const rafflesSinceLastWin =
    latestWonAt === null ? 0 : countRafflesSince(db, raffle.guild_id, latestWonAt);

  const reqMessages = raffle.req_messages ?? 0;
  const reqActiveDays = raffle.req_active_days ?? 0;
  const reqDays = raffle.req_days && raffle.req_days >= 1 ? raffle.req_days : 1;
  const raffleStart = raffle.starts_at ?? now;

  // Activity is always anchored to the raffle's start (post-announcement activity
  // can't create eligibility). Counts are already scoped to counted channels at
  // write time, so the window read needs no per-channel filtering.
  const window = activityWindow(raffleStart, reqDays);
  const dailyCounts = getCountsInWindow(db, raffle.guild_id, userId, window.startDay, window.endDay);

  // Eligibility locks when the raffle opens: if its activity measurement was
  // frozen then, that is what the gate judges, so messages sent after the doors
  // opened cannot create eligibility (design.md "Entry flow"). A member absent
  // from an existing snapshot had no counted activity in the window — a zero
  // measurement, not a missing one. Raffles that opened before snapshots existed
  // have none, and fall back to the live counts above.
  const frozenActivity = hasActivitySnapshot(db, raffle.raffle_id)
    ? (getFrozenActivity(db, raffle.raffle_id, userId) ?? { messages: 0, activeDays: 0 })
    : null;

  return {
    status: raffle.status as EligibilityInput["status"],
    blacklisted: isBlacklisted(db, raffle.guild_id, userId, now),
    isCreator: raffle.created_by !== null && raffle.created_by === userId,
    openToAll: raffle.open_to_all === 1,
    userRoleIds: ctx.userRoleIds,
    requiredRoleId: raffle.required_role_id,
    excludedRoleId: raffle.excluded_role_id,
    userSnowflake: userId,
    minAccountAgeDays: settings.minAccountAgeDays,
    minServerAgeDays: settings.minServerAgeDays,
    cooldownFree: raffle.cooldown_free === 1,
    cooldown: { cooldownDays: settings.cooldownDays, cooldownCount: settings.cooldownCount },
    wins,
    rafflesSinceLastWin,
    excludePriorWinners: raffle.exclude_prior_winners === 1,
    hasPriorWin: wins.length > 0,
    reqMessages,
    reqActiveDays,
    reqDays,
    raffleStart,
    joinedAt: ctx.joinedAt,
    dailyCounts,
    frozenActivity,
    alreadyEntered: hasEntry(db, raffle.raffle_id, userId),
    now,
  };
}

export interface AttemptResult {
  input: EligibilityInput;
  result: EligibilityResult;
}

/**
 * Attempt an entry: gather input, check eligibility, and on success write the
 * entry + audit row in one transaction and mirror it to the audit channel. The
 * gathered input is returned so the caller can quote numbers in a failure reply.
 */
export function attemptEntry(
  db: Database,
  notifier: Notifier,
  ctx: EntryContext,
): AttemptResult {
  const input = gatherEligibilityInput(db, ctx);
  const result = checkEligibility(input);
  if (!result.ok) {
    return { input, result };
  }

  const { raffle, userId, now } = ctx;
  try {
    db.transaction(() => {
      addEntry(db, raffle.raffle_id, userId, now);
      writeAudit(db, {
        guildId: raffle.guild_id,
        raffleId: raffle.raffle_id,
        eventType: AUDIT_EVENTS.entryAccepted,
        actorId: userId,
        payload: { userId },
        createdAt: now,
      });
    })();
  } catch {
    // A concurrent double-click loses the unique-constraint race; that user is
    // simply already entered.
    return { input, result: { ok: false, reason: "already_entered" } };
  }

  void notifier.mirrorAudit({
    guildId: raffle.guild_id,
    raffleId: raffle.raffle_id,
    eventType: AUDIT_EVENTS.entryAccepted,
    actorId: userId,
    payload: { userId },
    createdAt: now,
  });

  return { input, result: { ok: true } };
}

/**
 * Post a raffle's entry message (with the Enter button) to its resolved channel
 * when it opens, storing the message id. No-ops if the raffle is not open or no
 * announce channel is configured.
 */
/**
 * Project a raffle row (plus its guild's defaults) into the entry-message
 * card's input. Shared by every phase of the card — open, per-entry refresh,
 * close, and the draw's winner edit — so they can never disagree.
 */
export function buildEntryMessageInput(db: Database, raffle: RaffleRow): EntryMessageInput {
  const guild = getGuild(db, raffle.guild_id);
  const settings = resolveEntrySettings(raffle, {
    default_min_account_age_days: guild?.default_min_account_age_days ?? null,
    default_min_server_age_days: guild?.default_min_server_age_days ?? null,
    default_cooldown_days: guild?.default_cooldown_days ?? null,
    default_cooldown_count: guild?.default_cooldown_count ?? null,
  });
  return {
    name: raffle.name,
    prize: raffle.prize,
    description: raffle.description,
    openToAll: raffle.open_to_all === 1,
    reqMessages: raffle.req_messages,
    reqActiveDays: raffle.req_active_days,
    reqDays: raffle.req_days,
    minAccountAgeDays: settings.minAccountAgeDays,
    minServerAgeDays: settings.minServerAgeDays,
    startsAt: raffle.starts_at,
    endsAt: raffle.ends_at,
    cooldownDays: settings.cooldownDays,
    cooldownCount: settings.cooldownCount,
    excludePriorWinners: raffle.exclude_prior_winners === 1,
    hostId: raffle.created_by,
    entryCount: listEntrants(db, raffle.raffle_id).length,
    isTest: raffle.is_test === 1,
    cooldownFree: raffle.cooldown_free === 1,
  };
}

/**
 * Re-edit a raffle's entry message in place (e.g. after an accepted entry, to
 * bump the Entries count). Best-effort: a no-op without a stored message id or
 * resolvable channel. Keeps the Enter button while the raffle is open.
 */
export async function refreshEntryMessage(
  db: Database,
  notifier: Pick<Notifier, "editMessage">,
  raffleId: number,
  phase: EntryMessagePhase = { phase: "open" },
): Promise<void> {
  const raffle = getRaffle(db, raffleId);
  if (!raffle || !raffle.message_id) {
    return;
  }
  const guild = getGuild(db, raffle.guild_id);
  const channelId = resolveAnnounceChannelId(raffle.channel_id, guild?.announce_channel ?? null);
  if (!channelId) {
    return;
  }
  const content = formatEntryMessage(buildEntryMessageInput(db, raffle), phase);
  const components = phase.phase === "open" ? [buildEnterRow(raffleId).toJSON()] : [];
  await notifier.editMessage(channelId, raffle.message_id, content, components);
}

export async function announceOpenRaffle(
  db: Database,
  notifier: Notifier,
  raffleId: number,
): Promise<void> {
  const raffle = getRaffle(db, raffleId);
  if (!raffle || raffle.status !== "open") {
    return;
  }
  const guild = getGuild(db, raffle.guild_id);
  const channelId = resolveAnnounceChannelId(raffle.channel_id, guild?.announce_channel ?? null);
  if (!channelId) {
    // Without an entry message there is no Enter button and no announcement —
    // the raffle is open but invisible. Failures here are non-fatal by design,
    // so surface them to the mods on the audit channel instead of only a log.
    await notifier.postAudit(
      raffle.guild_id,
      `⚠️ Raffle #${raffleId} (**${raffle.name ?? "unnamed"}**) opened, but no announce channel is configured — its entry message was not posted. Set one with /raffle-mod config set announce-channel.`,
    );
    return;
  }

  const content = formatEntryMessage(buildEntryMessageInput(db, raffle));

  const messageId = await notifier.postEntryMessage(channelId, content, [
    buildEnterRow(raffleId).toJSON(),
  ]);
  if (messageId) {
    updateRaffleFields(db, raffleId, { message_id: messageId });
  } else {
    await notifier.postAudit(
      raffle.guild_id,
      `⚠️ Raffle #${raffleId} (**${raffle.name ?? "unnamed"}**) opened, but its entry message could not be posted to <#${channelId}> — members cannot see or enter it. Check my View Channel and Send Messages permissions there.`,
    );
  }
}

/**
 * When a raffle closes, edit its entry message to say entries are closed and
 * drop the Enter button, so members don't press a button that now rejects them.
 * Best-effort and idempotent: a no-op if the raffle never stored a message id or
 * its channel can't be resolved. The message id was saved by `announceOpenRaffle`.
 */
export async function closeEntryMessage(
  db: Database,
  notifier: Notifier,
  raffleId: number,
): Promise<void> {
  // The closed phase drops the Enter button (empty components).
  await refreshEntryMessage(db, notifier, raffleId, { phase: "closed" });
}
