import { useRef } from "react";
import { observer } from "r-state-tree/react";
import type {
  TokenCounts,
  TokenUsageDimension,
  TokenUsageKind,
  TokenUsagePeriod,
} from "../../contracts/models/token-usage";
import { type TokenUsageBreakdownRow, totalTokens } from "../../utils/token-usage-breakdown";
import { type TokenUsageStore, tokenUsageDimensions } from "../stores/TokenUsageStore";
import { TokenUsageCharts } from "./token-usage-charts";
import { Callout } from "./ui/callout";
import { Chip } from "./ui/chip";
import { CloseIcon, ForwardIcon } from "./ui/icons";
import { LoadingState } from "./ui/loading-state";
import { SegmentedControlButton, SegmentedControlGroup } from "./ui/segmented-control";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";

const periods = {
  today: "Today",
  "7-days": "Last 7 days",
  "30-days": "Last 30 days",
} satisfies Record<TokenUsagePeriod, string>;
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

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const cost = (value: number) => (value > 0 && value < 0.005 ? "<$0.01" : dollars.format(value));
const percent = (share: number) =>
  share > 0 && share < 0.0005 ? "<0.1%" : `${(share * 100).toFixed(1)}%`;
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const sessionCount = (count: number) =>
  `${count.toLocaleString()} session${count === 1 ? "" : "s"}`;
const tokenList = ({ input, cacheWrite, cacheRead, output }: TokenCounts) =>
  [
    `${compact.format(input)} new input`,
    `${compact.format(cacheWrite)} cache writes`,
    `${compact.format(cacheRead)} cache reads`,
    `${compact.format(output)} output`,
  ].join(" · ");

export const TokenUsagePanel = observer(function TokenUsagePanel({
  store,
}: {
  store: TokenUsageStore;
}) {
  const { breakdown, error, filter, loading, report } = store;
  const summary = useRef<HTMLDivElement>(null);
  const names = store.projectNames;
  const tokens = breakdown ? totalTokens(breakdown.total.tokens) : 0;
  const metric = breakdown?.total.costUsd === undefined ? "tokens" : store.metric;
  const rows =
    metric === "tokens"
      ? breakdown?.rows.toSorted((a, b) => totalTokens(b.tokens) - totalTokens(a.tokens))
      : breakdown?.rows;
  const nameOf = (dimension: TokenUsageDimension, value: string) =>
    dimension === "project"
      ? (names.get(value) ?? value)
      : dimension === "kind"
        ? kindName(value)
        : value;
  return (
    <div
      ref={summary}
      tabIndex={-1}
      className="grid scroll-mt-20 grid-cols-1 gap-4 text-xs outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControlGroup aria-label="Chart metric">
          <SegmentedControlButton
            active={metric === "cost"}
            disabled={breakdown?.total.costUsd === undefined}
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
          size="sm"
          aria-label="Period"
          className="ml-auto w-auto shrink-0"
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
      </div>
      {loading && <LoadingState label="Reading saved sessions" />}
      {error && <Callout variant="error">{error}</Callout>}
      {report && breakdown && rows && (
        <>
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
                    trailing={<CloseIcon />}
                    onClick={() => store.widen(dimension)}
                  >
                    <span className="truncate">{name}</span>
                  </Chip>
                );
              })}
            </div>
          )}

          {rows.length > 0 && (
            <>
              <div className="grid grid-cols-[1fr_auto_1fr] gap-3 tabular-nums sm:grid-cols-3">
                <div>
                  <p className="text-muted-foreground">Total tokens</p>
                  <p
                    className="text-xl font-semibold tracking-tight sm:text-2xl"
                    title={tokens.toLocaleString()}
                  >
                    {compact.format(tokens)}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">API estimate</p>
                  <p className="break-words text-xl font-semibold tracking-tight sm:text-2xl">
                    {breakdown.total.costUsd === undefined
                      ? "Unknown"
                      : cost(breakdown.total.costUsd)}
                  </p>
                </div>
                <div className="max-sm:text-right">
                  <p className="text-muted-foreground">Sessions</p>
                  <p className="text-xl font-semibold tracking-tight sm:text-2xl">
                    {breakdown.total.sessions.toLocaleString()}
                  </p>
                </div>
              </div>
              <div className="text-muted-foreground">
                <p>Estimate at API prices, not what you paid.</p>
                {breakdown.total.unpricedTokens > 0 && (
                  <p>
                    {compact.format(breakdown.total.unpricedTokens)} tokens excluded from cost
                    because the price is unknown.
                  </p>
                )}
              </div>
              <TokenUsageCharts
                key={JSON.stringify([filter, metric])}
                cells={breakdown.shown}
                metric={metric}
                report={report}
                today={store.period === "today"}
              />
            </>
          )}
          {report.missing.map(({ name, reason }) => (
            <p key={name} className="break-words text-muted-foreground select-text">
              {name} is not included. {reason}
            </p>
          ))}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <h3 className="text-sm font-semibold">
              {metric === "tokens" ? "Tokens" : "Estimated cost"} by{" "}
              {dimensions[store.by].toLowerCase()}
            </h3>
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
            <label className="flex items-center gap-2 text-muted-foreground phone:min-h-10">
              Token counts
              <Switch
                checked={store.showsTokens}
                onCheckedChange={(shows) => store.setShowsTokens(shows)}
              />
            </label>
          </div>
          {store.showsTokens && (
            <p className="text-muted-foreground tabular-nums">
              All: {tokenList(breakdown.total.tokens)}
            </p>
          )}
          {rows.length ? (
            <ul
              aria-label={`By ${dimensions[store.by].toLowerCase()}`}
              className="grid grid-cols-1 divide-y divide-border/60 rounded-xl border border-border bg-card"
            >
              {rows.map((row) => {
                const value = row.values[store.by] ?? "";
                return (
                  <UsageRow
                    key={value}
                    row={row}
                    tokenShare={
                      metric === "tokens" && tokens ? totalTokens(row.tokens) / tokens : undefined
                    }
                    name={nameOf(store.by, value)}
                    showsTokens={store.showsTokens}
                    onNarrow={
                      store.canNarrow
                        ? () => {
                            store.narrow(value);
                            summary.current?.focus({ preventScroll: true });
                            summary.current?.scrollIntoView?.({ block: "start" });
                          }
                        : undefined
                    }
                  />
                );
              })}
            </ul>
          ) : (
            <p className="text-muted-foreground">No recorded usage for this selection.</p>
          )}
        </>
      )}
    </div>
  );
});

const isPeriod = (value: string | undefined): value is TokenUsagePeriod =>
  value !== undefined && value in periods;

function UsageRow({
  row,
  tokenShare,
  name,
  showsTokens,
  onNarrow,
}: {
  row: TokenUsageBreakdownRow;
  tokenShare: number | undefined;
  name: string;
  showsTokens: boolean;
  onNarrow: (() => void) | undefined;
}) {
  const { costUsd, share, sessions, tokens, unpricedTokens } = row;
  const fraction = tokenShare ?? share;
  const content = (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 break-words font-medium">{name}</span>
          {onNarrow && (
            <div aria-hidden className="shrink-0 text-muted-foreground">
              <ForwardIcon />
            </div>
          )}
        </div>
        <span className="max-w-[60%] shrink-0 text-right tabular-nums">
          {tokenShare !== undefined && `${compact.format(totalTokens(tokens))} tokens · `}
          {costUsd === undefined ? "Cost unknown" : cost(costUsd)}
        </span>
      </div>
      <span className="flex justify-between gap-3 text-muted-foreground tabular-nums">
        <span>{sessionCount(sessions)}</span>
        {fraction !== undefined && <span>{percent(fraction)}</span>}
      </span>
      {fraction !== undefined && (
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-accent" style={{ width: `${fraction * 100}%` }} />
        </div>
      )}
      {unpricedTokens > 0 && (
        <span className="text-muted-foreground tabular-nums">
          {costUsd === undefined
            ? `No price for these ${compact.format(totalTokens(tokens))} tokens`
            : `Without ${compact.format(unpricedTokens)} tokens that have no known price`}
        </span>
      )}
      {showsTokens && (
        <span className="text-muted-foreground tabular-nums">{tokenList(tokens)}</span>
      )}
    </>
  );
  const layout = "grid w-full grid-cols-1 gap-1 rounded-lg px-4 py-3 text-left";
  return (
    <li>
      {onNarrow ? (
        <button
          type="button"
          className={`${layout} outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/25`}
          onClick={onNarrow}
        >
          {content}
        </button>
      ) : (
        <div className={layout}>{content}</div>
      )}
    </li>
  );
}
