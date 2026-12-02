// Thread Inbox (bb-thread-inbox) and BB Sidebar (bb-sidebar) let the user file
// a thread away: settle, park, or snooze it. A background compaction runs as a
// turn, which would bring such a thread back to Active and notify, so warm
// compaction skips it.

/** Plugins that answer `listLifecycle` with `InboxRow`s. Thread Inbox is a copy of BB Sidebar. */
export const FILING_SIDEBARS = ["bb-thread-inbox", "bb-sidebar"] as const;

/** The fields of a sidebar's `listLifecycle` row that decide its shelf. */
export interface InboxRow {
  threadId: string;
  settledAt: number | null;
  settledOverride?: "active" | "settled" | null;
  parkedAt?: number | null;
  snoozedUntil: number | null;
  snoozedAt?: number | null;
}

/**
 * Whether a sidebar shows this row's thread as settled, parked, or snoozed.
 * Mirrors their shared shelf rule: attention newer than the filing brings a
 * thread back to Active, and a snooze ends at its wake time.
 */
export function filedInInbox(row: InboxRow | undefined, latestAttentionAt: number, now: number): boolean {
  if (row === undefined) return false;
  // A snooze decides on its own: once woken or past its time, the thread is Active.
  if (row.snoozedUntil !== null) {
    const woke = row.snoozedAt != null && latestAttentionAt > row.snoozedAt;
    return !woke && row.snoozedUntil > now;
  }
  if (row.parkedAt != null) return latestAttentionAt <= row.parkedAt;
  if (row.settledAt !== null && row.settledOverride !== "active") return latestAttentionAt <= row.settledAt;
  return false;
}
