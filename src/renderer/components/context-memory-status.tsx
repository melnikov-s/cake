import { observer } from "r-state-tree/react";
import type {
  CakeChatMemoryStatus,
  MemoryStatusRun,
} from "../../contracts/cake-chats/memory-status";
import type { ContextInspectorStore, MemoryStatusFilter } from "../stores/ContextInspectorStore";
import {
  attemptsText,
  formatMemoryDate,
  formatMemoryTime,
  memoryReasonLabel,
  memoryRetryText,
  memoryStateBadge,
  memoryStateLabel,
  originalsRange,
} from "../lib/memory-status-text";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { LoadingSpinner } from "./ui/loading-state";
import { Select } from "./ui/select";
import { MEMORY_HEAL_MAX_CONCURRENCY } from "../../contracts/cake-chats/memory-heal";
import { cn } from "@/lib/utils";

const number = (value: number) => value.toLocaleString();

/** Decorative: the surrounding live region already names the activity. */
const Spinner = () => (
  <span
    aria-hidden
    className="size-3 shrink-0 rounded-full border border-muted-foreground/35 border-t-foreground motion-safe:animate-spin"
  />
);

/** Originals by outcome; every original is in exactly one segment. */
function CoverageBar({ originals }: { originals: CakeChatMemoryStatus["originals"] }) {
  const segments = [
    ["Summarized", originals.healthy, "bg-success/70"],
    ["Excerpt only", originals.degraded, "bg-warning/80"],
    ["Failed", originals.failed, "bg-destructive/80"],
    ["Pending", originals.pending, "bg-muted-foreground/45"],
    ["Not indexed", originals.uncovered, "bg-border"],
  ] as const;
  const total = segments.reduce((sum, [, count]) => sum + count, 0);
  if (total === 0) return null;
  return (
    <div
      role="img"
      aria-label={segments
        .filter(([, count]) => count > 0)
        .map(([label, count]) => `${label} ${number(count)}`)
        .join(", ")}
      className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted/60"
    >
      {segments.map(([label, count, color]) =>
        count > 0 ? (
          <span
            key={label}
            className={color}
            style={{ width: `${Math.max(0.75, (count / total) * 100)}%` }}
          />
        ) : null,
      )}
    </div>
  );
}

function Counts({
  items,
  showZero = false,
}: {
  items: readonly (readonly [string, number, string?])[];
  showZero?: boolean;
}) {
  const visible = items.filter(([, count], index) => showZero || index === 0 || count > 0);
  return (
    <span className="flex flex-wrap gap-x-2.5 gap-y-0.5">
      {visible.map(([label, count, color]) => (
        <span key={label} className="inline-flex items-baseline gap-1 whitespace-nowrap">
          {color && <span aria-hidden className={cn("size-1.5 self-center rounded-full", color)} />}
          <span className="font-mono tabular-nums text-foreground">{number(count)}</span>
          <span className="text-muted-foreground">{label}</span>
        </span>
      ))}
    </span>
  );
}

/** Listed ranges per state; the overview above carries the original/summary totals. */
const filterCount = (status: CakeChatMemoryStatus, filter: MemoryStatusRun["state"]) =>
  status.runs.filter((run) => run.state === filter).length;

const RunRow = observer(function RunRow({
  run,
  store,
}: {
  run: MemoryStatusRun;
  store: ContextInspectorStore;
}) {
  const range = originalsRange(run);
  const summaries =
    run.id === undefined
      ? undefined
      : run.nodes > 1
        ? `${number(run.nodes)} summaries from ${run.id}+${run.n}`
        : `summary ${run.id}+${run.n}`;
  const failure = run.state === "failed" || run.state === "degraded";
  // Failures recorded before Cake kept details carry no attempt time; newer ones without a
  // message (an empty reply, say) need none beyond their cause.
  const unrecorded =
    failure &&
    run.at === undefined &&
    run.reason !== undefined &&
    !["completion-skipped", "missing-original", "degraded-source"].includes(run.reason);
  const facts = [
    run.model,
    failure ? attemptsText(run.attempts) : undefined,
    run.at !== undefined ? `last ${formatMemoryTime(run.at, store.clock)}` : undefined,
  ].filter(Boolean);
  // The status read can predate the pass now building this range.
  const retry = store.memoryProgress?.active.some((item) => item.id === run.id && item.n === run.n)
    ? "running"
    : run.retry;
  return (
    <li className="space-y-1 py-1.5" data-slot="memory-status-run" data-state={run.state}>
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <Badge variant={memoryStateBadge[run.state]} size="xs" className="shrink-0">
          {memoryStateLabel[run.state]}
        </Badge>
        {run.reason && (
          <span className="font-medium text-foreground">{memoryReasonLabel[run.reason]}</span>
        )}
        <span className="text-muted-foreground">
          {[range, summaries, run.state === "uncovered" ? `${number(run.originals)} originals` : ""]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {run.state === "degraded" && run.id !== undefined && run.n !== undefined && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto h-6 px-1.5"
            onClick={() => void store.jumpTo({ id: run.id!, n: run.n! })}
          >
            Show in tree
          </Button>
        )}
      </div>
      {run.error ? (
        <pre
          className="line-clamp-3 whitespace-pre-wrap break-words rounded-md border border-border/60 bg-muted/30 px-2 py-1 font-mono text-xs leading-snug text-foreground/90"
          title={run.error}
        >
          {run.error}
        </pre>
      ) : (
        unrecorded && (
          <p className="text-muted-foreground">
            Error message not recorded (this failed before Cake kept failure details).
          </p>
        )
      )}
      {(facts.length > 0 || retry) && (
        <p className="text-muted-foreground">
          {facts.length > 0 && (
            <span title={run.at !== undefined ? formatMemoryDate(run.at) : undefined}>
              {facts.join(" · ")}
              {retry ? " · " : ""}
            </span>
          )}
          {retry && memoryRetryText(retry, run.state)}
        </p>
      )}
    </li>
  );
});

const LiveProgress = observer(function LiveProgress({ store }: { store: ContextInspectorStore }) {
  const progress = store.memoryProgress;
  if (!progress) return null;
  return (
    <div
      role="status"
      aria-label="Summarizing now"
      data-slot="memory-progress"
      className="space-y-1 rounded-md border border-accent/30 bg-accent/5 px-2 py-1.5"
    >
      <div className="flex items-center gap-1.5 font-medium text-foreground">
        <Spinner />
        Summarizing now
        <span className="font-normal text-muted-foreground">
          · {number(progress.remaining)} left in this pass
        </span>
      </div>
      {progress.active.length > 0 && (
        <ul className="space-y-0.5">
          {progress.active.map((item) => (
            <li
              key={`${item.id}+${item.n}`}
              className="flex flex-wrap gap-x-1.5 text-muted-foreground"
            >
              <span className="font-mono text-foreground">
                {item.id}+{item.n}
              </span>
              {originalsRange(item) && <span>{originalsRange(item)}</span>}
              <span>· {item.model ?? "choosing model"}</span>
              <span title={formatMemoryDate(item.startedAt)}>
                · started {formatMemoryTime(item.startedAt, store.clock)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {progress.queued.length > 0 && (
        <p className="text-muted-foreground">
          Next:{" "}
          <span className="font-mono">
            {progress.queued.map((item) => `${item.id}+${item.n}`).join(", ")}
          </span>
        </p>
      )}
    </div>
  );
});

const concurrencyChoices = Array.from(
  { length: MEMORY_HEAL_MAX_CONCURRENCY },
  (_, index) => index + 1,
);
const reasonLabels: ReadonlyMap<string, string> = new Map(Object.entries(memoryReasonLabel));

/** "Fix all": the only trigger that rebuilds broken summaries. Estimate first, then start. */
const HealPanel = observer(function HealPanel({ store }: { store: ContextInspectorStore }) {
  const heal = store.memoryHeal;
  const broken = store.brokenSummaries;
  if (!heal && broken === 0) return null;
  const preview = store.healPreview;
  const running = store.healing ? heal : undefined;
  const ended = heal && !running ? heal : undefined;
  return (
    <div
      data-slot="memory-heal"
      data-state={running ? "running" : preview ? "confirm" : (ended?.state ?? "idle")}
      className="space-y-1.5 rounded-md border border-border/60 bg-muted/20 px-2 py-1.5"
    >
      {running ? (
        <div role="status" aria-label="Fixing summaries" className="space-y-1">
          <div className="flex items-center gap-1.5">
            <Spinner />
            <span className="font-medium text-foreground">
              {running.state === "waiting" ? "Fix paused for the chat" : "Fixing summaries"}
            </span>
            <span className="text-muted-foreground">
              ·{" "}
              {running.running > running.concurrency
                ? `${running.running} running · lowering to ${running.concurrency} at once`
                : `${running.running}/${running.concurrency} at once`}
              {running.startedAt !== undefined &&
                ` · started ${formatMemoryTime(running.startedAt, store.clock)}`}
            </span>
            <Button
              variant="outline"
              size="sm"
              className="ml-auto h-6 px-2"
              disabled={store.healRequesting}
              onClick={() => void store.cancelHeal()}
            >
              Cancel
            </Button>
          </div>
          <HealCounts heal={running} />
        </div>
      ) : preview ? (
        <div className="space-y-1">
          <p className="text-foreground">
            Rebuild <span className="font-mono tabular-nums">{number(preview.broken)}</span> broken{" "}
            {preview.broken === 1 ? "summary" : "summaries"}: about{" "}
            <span className="font-mono tabular-nums">{number(preview.estimatedCalls)}</span> model{" "}
            {preview.estimatedCalls === 1 ? "call" : "calls"}, {store.healConcurrency} at once.
          </p>
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              className="h-6 px-2"
              disabled={!store.canHeal || preview.estimatedCalls === 0}
              onClick={() => void store.startHeal()}
            >
              Start
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2"
              onClick={() => store.dismissHealPreview()}
            >
              Not now
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-1">
          {ended && (
            <div role="status" aria-label="Last fix" className="space-y-0.5">
              <p className="text-foreground">
                <span className="font-medium">
                  {ended.state === "done"
                    ? "Fix finished"
                    : ended.state === "cancelled"
                      ? "Fix cancelled"
                      : "Fix stopped"}
                </span>
                {ended.finishedAt !== undefined && (
                  <span
                    className="text-muted-foreground"
                    title={formatMemoryDate(ended.finishedAt)}
                  >
                    {" "}
                    · {formatMemoryTime(ended.finishedAt, store.clock)}
                  </span>
                )}
              </p>
              <HealCounts heal={ended} />
              {ended.stoppedReason && (
                <p className="text-destructive">
                  {reasonLabels.get(ended.stoppedReason) ?? ended.stoppedReason}. Start again once
                  the summary model works.
                </p>
              )}
            </div>
          )}
          {broken > 0 && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-foreground">
                <span className="font-mono tabular-nums">{number(broken)}</span> broken{" "}
                {broken === 1 ? "summary" : "summaries"}
              </span>
              <label className="ml-auto flex items-center gap-1 text-muted-foreground">
                At once
                <Select
                  size="sm"
                  aria-label="Summaries fixed at once"
                  className="h-6 w-12 px-1.5"
                  value={store.healConcurrency}
                  onChange={(event) => store.setHealConcurrency(Number(event.target.value))}
                >
                  {concurrencyChoices.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </Select>
              </label>
              <Button
                variant="outline"
                size="sm"
                className="h-6 px-2"
                disabled={!store.canHeal || store.healPreviewLoading}
                onClick={() => void store.previewHeal()}
              >
                {store.healPreviewLoading ? "Estimating…" : "Fix all"}
              </Button>
            </div>
          )}
          {broken > 0 && store.uncoveredExcerpts > 0 && (
            <p className="text-muted-foreground">
              Fix all rebuilds summaries a since-fixed Cake bug broke;{" "}
              {number(store.uncoveredExcerpts)} other{" "}
              {store.uncoveredExcerpts === 1 ? "excerpt stays" : "excerpts stay"} as is.
            </p>
          )}
        </div>
      )}
      {store.healError && (
        <p role="alert" className="text-destructive">
          {store.healError}
        </p>
      )}
    </div>
  );
});

function HealCounts({ heal }: { heal: NonNullable<ContextInspectorStore["memoryHeal"]> }) {
  const total = heal.done + heal.failed + heal.remaining;
  const spend = [
    heal.calls > 0 ? `${number(heal.calls)} ${heal.calls === 1 ? "call" : "calls"}` : undefined,
    heal.averageCallMs !== undefined
      ? `${(heal.averageCallMs / 1000).toFixed(1)} s avg`
      : undefined,
    heal.tokens.input + heal.tokens.output > 0
      ? `${number(heal.tokens.input + heal.tokens.cacheRead)} in / ${number(heal.tokens.output)} out tokens`
      : undefined,
    heal.costUsd > 0 ? `$${heal.costUsd < 0.01 ? "<0.01" : heal.costUsd.toFixed(2)}` : undefined,
  ].filter(Boolean);
  return (
    <div className="space-y-1">
      {total > 0 && (
        <div className="flex h-1 w-full overflow-hidden rounded-full bg-muted/60" aria-hidden>
          <span className="bg-success/70" style={{ width: `${(heal.done / total) * 100}%` }} />
          <span
            className="bg-destructive/80"
            style={{ width: `${(heal.failed / total) * 100}%` }}
          />
        </div>
      )}
      <Counts
        showZero
        items={[
          ["fixed", heal.done, "bg-success/70"],
          ["failed again", heal.failed, "bg-destructive/80"],
          ["remaining", heal.remaining, "bg-muted-foreground/45"],
        ]}
      />
      {spend.length > 0 && <p className="text-muted-foreground">{spend.join(" · ")}</p>}
    </div>
  );
}

/** Durable chat memory health: what is summarized, pending, running, failed or never indexed. */
export const ContextMemoryStatus = observer(function ContextMemoryStatus({
  store,
}: {
  store: ContextInspectorStore;
}) {
  if (!store.supportsCompaction) return null;
  const status = store.memoryStatus;
  if (store.memoryStatusError)
    return (
      <Callout variant="error" role="alert">
        <span>Memory status unavailable: {store.memoryStatusError}</span>
        <Button
          variant="outline"
          size="sm"
          className="justify-self-start"
          onClick={() => void store.loadMemoryStatus()}
        >
          Try again
        </Button>
      </Callout>
    );
  if (!status)
    return store.memoryStatusLoading ? (
      <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
        <LoadingSpinner label="Checking memory summaries" /> Checking memory summaries…
      </div>
    ) : null;
  const { originals, nodes } = status;
  const total =
    originals.healthy +
    originals.degraded +
    originals.failed +
    originals.pending +
    originals.uncovered;
  const filters: [MemoryStatusFilter, string, number][] = (
    [
      ["failed", "Failed"],
      ["degraded", "Excerpt only"],
      ["pending", "Pending"],
      ["uncovered", "Not indexed"],
    ] as const
  )
    .map(([filter, label]): [MemoryStatusFilter, string, number] => [
      filter,
      label,
      filterCount(status, filter),
    ])
    .filter(([, , count]) => count > 0);
  const runs = store.visibleRuns;
  return (
    <section
      aria-label="Memory status"
      data-slot="memory-status"
      className="space-y-2 rounded-lg border border-border/75 bg-card/50 p-2.5 text-xs"
    >
      <header className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold text-foreground">Memory status</h3>
        <span className="text-muted-foreground" title={formatMemoryDate(status.checkedAt)}>
          {number(total)}
          {originals.uncoveredCapped ? "+" : ""} originals
          {status.paused ? " · chat paused" : ""}
        </span>
      </header>
      <CoverageBar originals={originals} />
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">Originals</dt>
        <dd>
          <Counts
            items={[
              ["summarized", originals.healthy, "bg-success/70"],
              ["excerpt only", originals.degraded, "bg-warning/80"],
              ["failed", originals.failed, "bg-destructive/80"],
              ["pending", originals.pending, "bg-muted-foreground/45"],
              [
                originals.uncoveredCapped ? "not indexed (at least)" : "not indexed",
                originals.uncovered,
                "bg-border",
              ],
            ]}
          />
        </dd>
        <dt className="text-muted-foreground">Summaries</dt>
        <dd>
          <Counts
            items={[
              ["healthy", nodes.healthy.firstLevel + nodes.healthy.merged],
              ["excerpt first-level", nodes.degraded.firstLevel],
              ["excerpt merged", nodes.degraded.merged],
              ["excerpt dependents", nodes.degraded.dependent],
              ["failed", nodes.failed.firstLevel + nodes.failed.merged],
              ["pending", nodes.pending.firstLevel + nodes.pending.merged],
            ]}
          />
        </dd>
        {status.failures.length > 0 && (
          <>
            <dt className="text-muted-foreground">Causes</dt>
            <dd className="flex flex-wrap gap-x-2.5 gap-y-0.5">
              {status.failures.map((failure) => (
                <span key={failure.reason} className="whitespace-nowrap">
                  <span className="font-mono tabular-nums text-foreground">
                    {number(failure.count)}
                  </span>{" "}
                  <span className="text-muted-foreground">{memoryReasonLabel[failure.reason]}</span>
                </span>
              ))}
            </dd>
          </>
        )}
      </dl>
      <HealPanel store={store} />
      <LiveProgress store={store} />
      {status.runs.length === 0 ? (
        !store.memoryProgress && (
          <p className="text-muted-foreground">
            {store.excerptDependents === 0
              ? "Every original is summarized."
              : `Every original has its own summary; ${number(store.excerptDependents)} merged ${store.excerptDependents === 1 ? "summary" : "summaries"} above them still ${store.excerptDependents === 1 ? "contains" : "contain"} excerpts.`}
          </p>
        )
      ) : (
        <div className="space-y-1">
          <div role="group" aria-label="Show problems" className="flex flex-wrap gap-1">
            {([["all", "All", status.runs.length], ...filters] as const).map(
              ([filter, label, count]) => (
                <Button
                  key={filter}
                  variant={store.memoryFilter === filter ? "outline" : "ghost"}
                  size="sm"
                  className="h-6 gap-1 px-2"
                  aria-pressed={store.memoryFilter === filter}
                  onClick={() => store.setMemoryFilter(filter)}
                >
                  {label}
                  <span className="font-mono tabular-nums text-muted-foreground">
                    {number(count)}
                  </span>
                </Button>
              ),
            )}
          </div>
          {store.jumpError && (
            <p role="alert" className="text-muted-foreground">
              {store.jumpError}
            </p>
          )}
          <ul
            aria-label="Memory problems"
            className="max-h-64 divide-y divide-border/50 overflow-auto pr-1"
          >
            {runs.map((run) => (
              <RunRow
                key={`${run.state}:${run.id ?? "u"}+${run.n ?? 0}:${run.fromEntryId ?? ""}`}
                run={run}
                store={store}
              />
            ))}
          </ul>
          {status.omittedRuns > 0 && (
            <p className="text-muted-foreground">
              {number(status.omittedRuns)} more problem ranges are not listed.
            </p>
          )}
        </div>
      )}
    </section>
  );
});
