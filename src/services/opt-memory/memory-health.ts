import {
  memoryRetry,
  type MemoryNodeStatus,
  type MemoryStatusReason,
  type MemoryStatusRun,
} from "../../contracts/cake-chats/memory-status";
import {
  isDegradedMemoryNode,
  type MemoryTreeState,
  type SourceRange,
  type StoredNode,
} from "./memory-tree";

/** Excerpts carry their retry; pending and failed ones depend on the live pass. */
type Detail = MemoryNodeStatus;
type Item = Detail & {
  readonly state: "pending" | "failed" | "degraded";
  readonly id: number;
  readonly n: number;
  readonly fromEntryId?: number;
  readonly throughEntryId?: number;
};
type Level = { firstLevel: number; merged: number };
type Pending = NonNullable<MemoryTreeState["pending"]>;
type Link = Pending["forest"][number]["link"];

/**
 * Read-only health projection of one memory tree, from persisted state and immutable nodes.
 * Build and repair publish a merged summary as degraded whenever a child is, so a healthy
 * node roots a healthy subtree: traversal stops there and reads only degraded subtrees and
 * the bounded pending window.
 */
export async function memoryHealth(
  current: MemoryTreeState,
  node: (entry: number, signal: AbortSignal) => Promise<StoredNode>,
  sourceRange: (found: StoredNode, signal: AbortSignal) => Promise<SourceRange>,
  /** Fix all covers this excerpt's own failure (memory-tree's heal generations). */
  healable: (found: StoredNode) => boolean,
  signal: AbortSignal,
) {
  const originals = { healthy: 0, degraded: 0, pending: 0, failed: 0 };
  const level = (): Level => ({ firstLevel: 0, merged: 0 });
  const nodes = {
    healthy: level(),
    degraded: { ...level(), dependent: 0, fixable: 0 },
    pending: level(),
    failed: level(),
  };
  const failures = new Map<MemoryStatusReason, number>();
  const items: Item[] = [];
  const statuses = new Map<string, Detail>();
  const healthy: { id: number; n: number }[] = [];
  const fail = (reason: MemoryStatusReason) =>
    failures.set(reason, (failures.get(reason) ?? 0) + 1);

  const idle = { paused: false, running: false };
  const visit = async (found: StoredNode): Promise<void> => {
    signal.throwIfAborted();
    if (!isDegradedMemoryNode(found)) {
      healthy.push({ id: found.id, n: found.n });
      originals.healthy += found.n;
      nodes.healthy.firstLevel += found.n;
      nodes.healthy.merged += found.n - 1;
      return;
    }
    // Excerpts written before failure details were recorded carry only a text marker.
    const reason: MemoryStatusReason =
      found.degraded?.reason ?? (found.n === 1 ? "unrecorded" : "degraded-source");
    const retry = memoryRetry("degraded", reason, idle, healable(found))!;
    const detail: Detail = { ...found.degraded, state: "degraded", reason, retry };
    if (retry === "fix-all") nodes.degraded.fixable += 1;
    statuses.set(`${found.id}+${found.n}`, detail);
    if (found.n === 1) {
      originals.degraded += 1;
      nodes.degraded.firstLevel += 1;
      fail(reason);
      items.push({
        ...detail,
        state: "degraded",
        id: found.id,
        n: 1,
        ...(found.original === undefined
          ? null
          : { fromEntryId: found.original, throughEntryId: found.original }),
      });
      return;
    }
    if (reason === "degraded-source") nodes.degraded.dependent += 1;
    else {
      nodes.degraded.merged += 1;
      fail(reason);
      items.push({
        ...detail,
        state: "degraded",
        id: found.id,
        n: found.n,
        ...(await sourceRange(found, signal)),
      });
    }
    await Promise.all(
      (found.children ?? []).map(async (entry) => visit(await node(entry, signal))),
    );
  };

  const pending = current.pending;
  const visitLink = async (link: Link): Promise<void> => {
    if ("entry" in link) return visit(await node(link.entry, signal));
    const job = pending!.jobs[link.job]!;
    if (job.entry !== undefined) return visit(await node(job.entry, signal));
    const state = job.failure ? "failed" : "pending";
    const detail: Detail = job.failure ? { ...job.failure, state: "failed" } : { state: "pending" };
    statuses.set(`${job.id}+${job.n}`, detail);
    if (job.n === 1) {
      originals[state] += 1;
      nodes[state].firstLevel += 1;
      if (job.failure) fail(job.failure.reason);
      items.push({
        ...detail,
        state,
        id: job.id,
        n: 1,
        ...(job.original === undefined
          ? null
          : { fromEntryId: job.original, throughEntryId: job.original }),
      });
      return;
    }
    nodes[state].merged += 1;
    if (job.failure) {
      fail(job.failure.reason);
      items.push({ ...detail, state, id: job.id, n: job.n });
    }
    await Promise.all([job.left, job.right].map((child) => child && visitLink(child)));
  };
  if (pending) await Promise.all(pending.forest.map((root) => visitLink(root.link)));
  else
    await Promise.all(current.forest.map(async (range) => visit(await node(range.entry, signal))));

  items.sort((a, b) => a.id - b.id || b.n - a.n);
  healthy.sort((a, b) => a.id - b.id);
  return {
    originals,
    nodes,
    failures: [...failures].map(([reason, count]) => ({ reason, count })),
    runs: groupRuns(items),
    /** Status of one indexed range, or undefined when it is not in the current tree. */
    statusOf(id: number, n: number): Detail | undefined {
      const known = statuses.get(`${id}+${n}`);
      if (known) return known;
      let low = 0;
      let high = healthy.length - 1;
      while (low <= high) {
        const middle = (low + high) >> 1;
        const range = healthy[middle]!;
        if (range.id + range.n <= id) low = middle + 1;
        else if (range.id > id) high = middle - 1;
        else return id + n <= range.id + range.n ? { state: "healthy" } : undefined;
      }
      return undefined;
    },
    /** Newest original already in the tree or its pending window. */
    indexedThrough: (pending?.jobs ?? []).reduce(
      (newest, job) => Math.max(newest, job.original ?? -1),
      current.through ?? -1,
    ),
  };
}

/** Adjacent problems with one outcome collapse into a run; the latest attempt represents it. */
function groupRuns(items: readonly Item[]): MemoryStatusRun[] {
  const runs: (MemoryStatusRun & { end: number })[] = [];
  for (const item of items) {
    const last = runs.at(-1);
    if (
      last &&
      last.state === item.state &&
      last.n === 1 &&
      item.n === 1 &&
      last.end === item.id &&
      last.reason === item.reason &&
      last.retry === item.retry &&
      last.model === item.model
    ) {
      const newer = (item.at ?? -Infinity) >= (last.at ?? -Infinity);
      runs[runs.length - 1] = {
        ...last,
        ...(newer && item.error !== undefined ? { error: item.error } : null),
        ...(newer && item.at !== undefined ? { at: item.at } : null),
        ...(item.attempts !== undefined
          ? { attempts: Math.max(last.attempts ?? 0, item.attempts) }
          : null),
        ...(item.throughEntryId === undefined ? null : { throughEntryId: item.throughEntryId }),
        nodes: last.nodes + 1,
        originals: last.originals + 1,
        end: item.id + 1,
      };
      continue;
    }
    runs.push({ ...item, nodes: 1, originals: item.n, end: item.id + item.n });
  }
  return runs.map(({ end: _, ...run }) => run);
}
