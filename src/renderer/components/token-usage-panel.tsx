import { observer } from "r-state-tree/react";
import type {
  TokenCounts,
  TokenUsageDimension,
  TokenUsageKind,
  TokenUsagePeriod,
} from "../../contracts/models/token-usage";
import { type TokenUsageBreakdownRow, totalTokens } from "../../utils/token-usage-breakdown";
import { type TokenUsageStore, tokenUsageDimensions } from "../stores/TokenUsageStore";
import { Callout } from "./ui/callout";
import { Chip } from "./ui/chip";
import { CloseIcon } from "./ui/icons";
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
  const nameOf = (dimension: TokenUsageDimension, value: string) =>
    dimension === "project"
      ? store.projectName(value)
      : dimension === "kind"
        ? kindName(value)
        : value;
  return (
    <div className="grid min-h-0 gap-3 overflow-y-auto px-4 pt-3 pb-4 text-xs">
      <div className="grid gap-0.5">
        <div className="flex items-center justify-between gap-3">
          {breakdown && (
            <p>
              <span className="text-base font-semibold tabular-nums">
                {breakdown.total.costUsd === undefined && breakdown.total.unpricedTokens
                  ? "Cost unknown"
                  : cost(breakdown.total.costUsd ?? 0)}
              </span>
              <span className="ml-2 text-muted-foreground tabular-nums">
                {sessionCount(breakdown.total.sessions)}
              </span>
            </p>
          )}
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
        <p className="text-muted-foreground">Estimate at API prices, not what you paid.</p>
      </div>
      {loading && <LoadingState label="Reading saved sessions" />}
      {error && <Callout variant="error">{error}</Callout>}
      {report && breakdown && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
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
          {store.showsTokens && (
            <p className="text-muted-foreground tabular-nums">
              All: {tokenList(breakdown.total.tokens)}
            </p>
          )}
          {breakdown.rows.length ? (
            <ul aria-label={`By ${dimensions[store.by].toLowerCase()}`} className="-mx-2 grid">
              {breakdown.rows.map((row) => {
                const value = row.values[store.by] ?? "";
                return (
                  <UsageRow
                    key={value}
                    row={row}
                    name={nameOf(store.by, value)}
                    showsTokens={store.showsTokens}
                    onNarrow={store.canNarrow ? () => store.narrow(value) : undefined}
                  />
                );
              })}
            </ul>
          ) : (
            <p className="text-muted-foreground">No tokens used in this period.</p>
          )}
          {report.missing.map(({ name, reason }) => (
            <p key={name} className="break-words text-muted-foreground select-text">
              {name} is not included. {reason}
            </p>
          ))}
        </>
      )}
    </div>
  );
});

const isPeriod = (value: string | undefined): value is TokenUsagePeriod =>
  value !== undefined && value in periods;

function UsageRow({
  row,
  name,
  showsTokens,
  onNarrow,
}: {
  row: TokenUsageBreakdownRow;
  name: string;
  showsTokens: boolean;
  onNarrow: (() => void) | undefined;
}) {
  const { costUsd, share, sessions, tokens, unpricedTokens } = row;
  const content = (
    <>
      <span className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 break-words">{name}</span>
        <span className="shrink-0 tabular-nums">
          {costUsd === undefined ? "Cost unknown" : cost(costUsd)}
        </span>
      </span>
      <span className="flex justify-between gap-3 text-muted-foreground tabular-nums">
        <span>{sessionCount(sessions)}</span>
        {share !== undefined && <span>{percent(share)}</span>}
      </span>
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
  const layout = "grid w-full gap-0.5 rounded-md px-2 py-1.5 text-left";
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
