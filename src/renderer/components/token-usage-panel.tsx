import { useRef } from "react";
import { observer } from "r-state-tree/react";
import type {
  TokenUsageDimension,
  TokenUsageKind,
  TokenUsagePeriod,
} from "../../contracts/models/token-usage";
import { totalTokens } from "../../utils/token-usage-breakdown";
import { formatCost, formatTokens } from "../lib/usage-format";
import { cn } from "../lib/utils";
import { type TokenUsageStore, tokenUsageDimensions } from "../stores/TokenUsageStore";
import { MessageCostSection } from "./message-cost-section";
import { TokenUsageCharts } from "./token-usage-charts";
import { TokenUsageSkeleton } from "./token-usage-skeleton";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { Chip } from "./ui/chip";
import { HelpTip } from "./ui/help-tip";
import { CloseIcon } from "./ui/icons";
import { LoadingState } from "./ui/loading-state";
import { SegmentedControlButton, SegmentedControlGroup } from "./ui/segmented-control";
import { Select } from "./ui/select";
import { AfterLoadingDelay } from "./ui/skeleton";
import { Switch } from "./ui/switch";
import { UsageBreakdownList, type UsageMetric } from "./usage-breakdown-list";
import { UsageSection, usageCardClassName } from "./usage-section";

const periods = {
  today: "Today",
  "7-days": "Last 7 days",
  "30-days": "Last 30 days",
} satisfies Record<TokenUsagePeriod, string>;
const isPeriod = (value: string | undefined): value is TokenUsagePeriod =>
  value !== undefined && value in periods;
const dimensions = {
  project: "Project",
  kind: "Kind",
  model: "Model",
} satisfies Record<TokenUsageDimension, string>;
const kinds = {
  "project-chat": "Project Chat",
  "cake-chat": "Cake Chat",
  delegated: "Delegated sessions",
  subagent: "Subagents",
  "my-session": "My Sessions",
  "side-chat": "Side chats",
  automation: "Automations",
  other: "Other",
} satisfies Record<TokenUsageKind, string>;
const kindName = (value: string) =>
  Object.entries(kinds).find(([kind]) => kind === value)?.[1] ?? value;
const time = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** Without a known price, only tokens can be compared. */
const shownMetric = ({ breakdown, metric }: TokenUsageStore): UsageMetric =>
  breakdown?.rows.length && breakdown.total.costUsd === undefined ? "tokens" : metric;

/** What the numbers cover, or that they are still being read. */
export const TokenUsageScope = observer(function TokenUsageScope({
  store,
}: {
  store: TokenUsageStore;
}) {
  const { loading, report } = store;
  if (report)
    return (
      <p className="flex min-h-5 items-center gap-1 text-xs text-muted-foreground tabular-nums">
        {time.format(report.since)} – {time.format(report.until)}
        <HelpTip
          subject="these numbers"
          text="Counts the sessions saved on this computer. Times are local."
          className="-my-1"
        />
      </p>
    );
  return (
    <div className="min-h-5">
      {loading && (
        <AfterLoadingDelay>
          <LoadingState label="Reading saved sessions" />
        </AfterLoadingDelay>
      )}
    </div>
  );
});

export const TokenUsageControls = observer(function TokenUsageControls({
  store,
}: {
  store: TokenUsageStore;
}) {
  const metric = shownMetric(store);
  return (
    <>
      <SegmentedControlGroup aria-label="Measure">
        <SegmentedControlButton
          active={metric === "cost"}
          disabled={metric !== store.metric}
          className="disabled:opacity-40"
          onClick={() => store.setMetric("cost")}
        >
          API cost
        </SegmentedControlButton>
        <SegmentedControlButton
          active={metric === "tokens"}
          onClick={() => store.setMetric("tokens")}
        >
          Total tokens
        </SegmentedControlButton>
      </SegmentedControlGroup>
      <Select
        aria-label="Period"
        className="ml-auto h-8.5 w-auto shrink-0"
        value={store.period}
        onChange={({ target }) => {
          const period = Object.keys(periods).find((id) => id === target.value);
          if (isPeriod(period)) store.setPeriod(period);
        }}
      >
        {Object.entries(periods).map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </Select>
    </>
  );
});

export const TokenUsagePanel = observer(function TokenUsagePanel({
  store,
}: {
  store: TokenUsageStore;
}) {
  const { breakdown, error, filter, loading, report } = store;
  const summary = useRef<HTMLDivElement>(null);
  const metric = shownMetric(store);
  const nameOf = (dimension: TokenUsageDimension, value: string) =>
    dimension === "project"
      ? (store.projectNames.get(value) ?? value.split("/").at(-1) ?? value)
      : dimension === "kind"
        ? kindName(value)
        : value;
  const rows =
    metric === "tokens"
      ? breakdown?.rows.toSorted((a, b) => totalTokens(b.tokens) - totalTokens(a.tokens))
      : breakdown?.rows;
  return (
    <div className="@container">
      {error && (
        <Callout variant="error" className="mb-6">
          <p className="break-words select-text">{error}</p>
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start"
            onClick={() => void store.load(true)}
          >
            Try again
          </Button>
        </Callout>
      )}
      {loading && !report && <TokenUsageSkeleton today={store.period === "today"} />}
      {report && breakdown && rows && (
        <div
          ref={summary}
          tabIndex={-1}
          aria-busy={loading}
          className={cn(
            "grid grid-cols-1 gap-8 outline-none transition-opacity",
            loading && "opacity-70 delay-300",
          )}
        >
          <div className="grid grid-cols-1 gap-3">
            {tokenUsageDimensions.some((dimension) => filter[dimension] !== undefined) && (
              <div role="group" aria-label="Narrowed to" className="flex flex-wrap gap-1.5">
                {tokenUsageDimensions.map((dimension) => {
                  const value = filter[dimension];
                  if (value === undefined) return null;
                  const name = nameOf(dimension, value);
                  return (
                    <Chip
                      key={dimension}
                      className="max-w-full phone:h-10"
                      aria-label={`Stop narrowing to ${name}`}
                      aria-pressed={undefined}
                      trailing={<CloseIcon size={12} />}
                      onClick={() => store.widen(dimension)}
                    >
                      <span className="truncate">{name}</span>
                    </Chip>
                  );
                })}
              </div>
            )}
            {rows.length > 0 && <Totals total={breakdown.total} metric={metric} />}
            {report.missing.length > 0 && (
              <ul className="grid gap-0.5 text-xs text-muted-foreground select-text">
                {report.missing.map(({ name, reason }) => (
                  <li key={name} className="break-words">
                    {name} is not included. {reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {rows.length ? (
            <>
              <TokenUsageCharts
                key={JSON.stringify([filter, metric])}
                cells={breakdown.shown}
                metric={metric}
                report={report}
                today={store.reportPeriod === "today"}
              />
              <MessageCostSection
                costs={store.messageCosts}
                withoutMessages={report.withoutMessages}
              />
              <UsageSection
                title={`${metric === "tokens" ? "Tokens" : "Cost"} by ${dimensions[store.by].toLowerCase()}`}
                actions={
                  <div className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-2 @xl:w-auto">
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground phone:min-h-10">
                      Token counts
                      <Switch
                        checked={store.showsTokens}
                        onCheckedChange={(shows) => store.setShowsTokens(shows)}
                      />
                    </label>
                    <SegmentedControlGroup size="sm" aria-label="Break down by">
                      {tokenUsageDimensions.map((dimension) => (
                        <SegmentedControlButton
                          key={dimension}
                          size="sm"
                          active={store.by === dimension}
                          disabled={filter[dimension] !== undefined}
                          className="disabled:opacity-40"
                          onClick={() => store.setBreakdown(dimension)}
                        >
                          {dimensions[dimension]}
                        </SegmentedControlButton>
                      ))}
                    </SegmentedControlGroup>
                  </div>
                }
              >
                <UsageBreakdownList
                  label={dimensions[store.by]}
                  rows={rows.map((row) => ({ value: row.values[store.by] ?? "", row }))}
                  total={breakdown.total}
                  metric={metric}
                  showsTokens={store.showsTokens}
                  nameOf={(value) => nameOf(store.by, value)}
                  onNarrow={
                    store.canNarrow
                      ? (value) => {
                          store.narrow(value);
                          summary.current?.focus({ preventScroll: true });
                          // `scrollIntoView` would also move the window under its title bar.
                          const page = summary.current?.closest("[data-slot=usage-scroll]");
                          if (page) page.scrollTop = 0;
                        }
                      : undefined
                  }
                />
              </UsageSection>
            </>
          ) : (
            <p
              className={cn(
                usageCardClassName,
                "px-4 py-12 text-center text-xs text-muted-foreground",
              )}
            >
              No recorded usage for this selection.
            </p>
          )}
        </div>
      )}
    </div>
  );
});

function Totals({
  total: { costUsd, sessions, tokens, unpricedTokens },
  metric,
}: {
  total: NonNullable<TokenUsageStore["breakdown"]>["total"];
  metric: UsageMetric;
}) {
  const count = totalTokens(tokens);
  const cost = {
    label: "Cost",
    value: costUsd === undefined ? "Unknown" : formatCost(costUsd),
    title: undefined,
  };
  const all = {
    label: "Total tokens",
    value: formatTokens(count),
    title: count.toLocaleString("en-US"),
  };
  const figures = [
    ...(metric === "cost" ? [cost, all] : [all, cost]),
    { label: "Sessions", value: sessions.toLocaleString("en-US"), title: undefined },
  ];
  return (
    <div className="grid gap-2">
      <dl className="grid grid-flow-col grid-rows-[auto_auto] justify-start gap-x-10 tabular-nums phone:gap-x-6">
        {figures.map(({ label, value, title }, index) => (
          <div key={label} className="row-span-2 grid grid-rows-subgrid">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd
              title={title}
              className={cn(
                "self-baseline font-semibold tracking-tight",
                index === 0 ? "text-3xl" : "text-lg text-foreground/85",
              )}
            >
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">
        The cost is an estimate at API prices, not what you paid.
        {unpricedTokens > 0 &&
          ` It leaves out ${formatTokens(unpricedTokens)} tokens without a known price.`}
      </p>
    </div>
  );
}
