import { useRef } from "react";
import { observer } from "r-state-tree/react";
import type { TokenUsageDimension, TokenUsageKind } from "../../contracts/models/token-usage";
import { totalTokens } from "../../utils/token-usage-breakdown";
import { cn } from "../lib/utils";
import { type TokenUsageStore, tokenUsageDimensions } from "../stores/TokenUsageStore";
import { MessageCostSection } from "./message-cost-section";
import { TokenUsageCharts } from "./token-usage-charts";
import { TokenUsageTotals } from "./token-usage-totals";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { Chip } from "./ui/chip";
import { CloseIcon } from "./ui/icons";
import { SegmentedControlButton, SegmentedControlGroup } from "./ui/segmented-control";
import { Switch } from "./ui/switch";
import { UsageBreakdownList } from "./usage-breakdown-list";
import { UsageSection, usageCardClassName } from "./usage-section";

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

/** Where the tokens of a period went. The same page before and after its numbers are read. */
export const TokenUsagePanel = observer(function TokenUsagePanel({
  store,
}: {
  store: TokenUsageStore;
}) {
  const { breakdown, error, filter, loading, range, report, shownMetric: metric } = store;
  const summary = useRef<HTMLDivElement>(null);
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
  const empty = rows?.length === 0;
  return (
    <div className="grid grid-cols-1 gap-4">
      {error && (
        <Callout variant="error">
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
      {(report || loading) && (
        <div
          ref={summary}
          tabIndex={-1}
          aria-busy={loading}
          className={cn(
            "grid grid-cols-1 gap-4 outline-none transition-opacity",
            loading && report && "opacity-70 delay-300",
          )}
        >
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
          <TokenUsageTotals
            range={range}
            total={empty ? undefined : breakdown?.total}
            metric={metric}
            missing={report?.missing ?? []}
            pending={!report}
          />
          {empty ? (
            <p
              className={cn(
                usageCardClassName,
                "px-4 py-12 text-center text-xs text-muted-foreground",
              )}
            >
              No recorded usage for this selection.
            </p>
          ) : (
            <>
              <TokenUsageCharts cells={breakdown?.shown} metric={metric} range={range} />
              <MessageCostSection
                costs={store.messageCosts}
                pending={!report}
                withoutMessages={report?.withoutMessages ?? []}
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
                  rows={rows?.map((row) => ({ value: row.values[store.by] ?? "", row }))}
                  total={breakdown?.total}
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
          )}
        </div>
      )}
    </div>
  );
});
