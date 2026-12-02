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
 * Whether an idle thread is still filed according to its shelf timestamps.
 * Newer attention wakes a filed thread, and a snooze ends at its wake time.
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
