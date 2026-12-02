// An optional sidebar can be absent. If one in use cannot answer, skip the
// warm turn rather than risk waking a thread the user filed.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { filedInInbox, type InboxRow } from "./inbox.js";

const SIDEBARS = ["bb-thread-inbox", "bb-sidebar"];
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
  function reportOnce(pluginId: string, level: "info" | "warn", message: string) {
    const key = `${pluginId}:${level}`;
    if (reported.has(key)) return;
    reported.add(key);
    bb.log[level](`${pluginId} ${message}`);
  }

  async function readRows(pluginId: string, listPlugins: typeof bb.sdk.plugins.list) {
    try {
      const { rows } = await bb.sdk.plugins.callRpc({
        pluginId,
        method: "listLifecycle",
        input: {},
        outputSchema: lifecycleSchema,
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      });
      return new Map(rows.map((row) => [row.threadId, row]));
    } catch (error) {
      const status = await listPlugins().catch(() => null);
      if (
        status &&
        !status.plugins.some((plugin) => plugin.id === pluginId && plugin.enabled && ANSWERING.has(plugin.status))
      ) {
        reportOnce(pluginId, "info", "is not running; background compaction does not check its shelves");
        return new Map<string, InboxRow>();
      }
      reportOnce(pluginId, "warn", `shelves unavailable, skipping background compaction: ${String(error)}`);
      return null;
    }
  }

  return {
    /** A child turn wakes its filed ancestors, so check the same path before starting one. */
    async warmSkipReason(threadId: string) {
      let inventory: ReturnType<typeof bb.sdk.plugins.list> | undefined;
      const listPlugins = () => (inventory ??= bb.sdk.plugins.list());
      const shelves = await Promise.all(SIDEBARS.map((pluginId) => readRows(pluginId, listPlugins)));
      if (shelves.includes(null)) return "sidebar shelves unavailable";
      if (shelves.every((rows) => !rows?.size)) return null;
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
          return null;
        }
        // The sidebars stop waking at an archived or deleted ancestor.
        if (id !== threadId && (thread.archivedAt !== null || thread.deletedAt !== null)) return null;
        if (shelves.some((rows) => filedInInbox(rows?.get(thread.id), thread.latestAttentionAt, now))) {
          return "filed in Thread Inbox or BB Sidebar";
        }
        id = thread.parentThreadId;
      }
      return null;
    },
  };
}
