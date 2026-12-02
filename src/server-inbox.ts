// Reads the shelf rows of Thread Inbox and BB Sidebar through their
// `listLifecycle` RPC. Both are optional: one that is not installed, not
// enabled, or broken contributes nothing, and with neither compaction works as
// before. When one is starting or running but does not answer, a thread counts
// as filed: skipping one background compaction is cheaper than reopening a
// thread the user filed.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { filedInInbox, FILING_SIDEBARS, type InboxRow } from "./inbox.js";

const RPC_TIMEOUT_MS = 5_000;
/** Deeper trees than this are not walked; BB nests delegated threads a few levels at most. */
const MAX_DEPTH = 20;
/** Plugin states in which a sidebar should answer soon. Others will not answer until the user acts. */
const ANSWERING = new Set(["starting", "running", "degraded"]);

const lifecycleSchema = z
  .object({
    rows: z.array(
      z
        .object({
          threadId: z.string(),
          settledAt: z.number().nullable(),
          settledOverride: z.enum(["active", "settled"]).nullable().optional(),
          parkedAt: z.number().nullable().optional(),
          snoozedUntil: z.number().nullable(),
          snoozedAt: z.number().nullable().optional(),
        })
        .passthrough(),
    ),
  })
  .passthrough();

export function createInboxReader(bb: BbPluginApi) {
  // The pill asks on every refresh; say each thing once per load.
  const reported = new Set<string>();
  function reportOnce(key: string, level: "info" | "warn", message: string) {
    if (reported.has(key)) return;
    reported.add(key);
    bb.log[level](message);
  }

  async function inUse(pluginId: string): Promise<boolean> {
    const { plugins } = await bb.sdk.plugins.list();
    return plugins.some((plugin) => plugin.id === pluginId && plugin.enabled && ANSWERING.has(plugin.status));
  }

  /** One sidebar's rows, or none when it is not in use. Throws when it is in use and cannot answer. */
  async function readSidebar(pluginId: string): Promise<InboxRow[]> {
    try {
      const { rows } = await bb.sdk.plugins.callRpc({
        pluginId,
        method: "listLifecycle",
        input: {},
        outputSchema: lifecycleSchema,
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });
      return rows;
    } catch (error) {
      if (!(await inUse(pluginId))) {
        reportOnce(pluginId, "info", `${pluginId} is not running; background compaction does not check its shelves`);
        return [];
      }
      throw error;
    }
  }

  /** Every sidebar's rows by thread. Throws when a sidebar in use cannot answer. */
  async function readRows(): Promise<Map<string, InboxRow[]>> {
    const byThread = new Map<string, InboxRow[]>();
    for (const rows of await Promise.all(FILING_SIDEBARS.map(readSidebar))) {
      for (const row of rows) byThread.set(row.threadId, [...(byThread.get(row.threadId) ?? []), row]);
    }
    return byThread;
  }

  return {
    /**
     * Whether Thread Inbox or BB Sidebar shows this thread, or a thread above
     * it, as settled, parked, or snoozed. They show a child on its root's shelf
     * and wake the ancestors when the child starts a turn, so a filed ancestor
     * keeps the whole tree quiet.
     */
    async isFiled(threadId: string): Promise<boolean> {
      let rows: Map<string, InboxRow[]>;
      try {
        rows = await readRows();
      } catch (error) {
        reportOnce(
          "unreadable",
          "warn",
          `could not read the Thread Inbox or BB Sidebar shelves, skipping background compaction: ${String(error)}`,
        );
        return true;
      }
      const now = Date.now();
      const seen = new Set<string>();
      let id: string | null = threadId;
      while (id !== null && !seen.has(id) && seen.size < MAX_DEPTH) {
        seen.add(id);
        let thread: Awaited<ReturnType<typeof bb.sdk.threads.get>>;
        try {
          thread = await bb.sdk.threads.get({ threadId: id });
        } catch {
          // The sidebars also stop at an ancestor they cannot load.
          return false;
        }
        // The sidebars stop waking at an archived or deleted ancestor.
        if (id !== threadId && (thread.archivedAt !== null || thread.deletedAt !== null)) return false;
        if (rows.get(id)?.some((row) => filedInInbox(row, thread.latestAttentionAt, now))) return true;
        id = thread.parentThreadId;
      }
      return false;
    },
  };
}
