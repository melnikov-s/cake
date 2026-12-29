import type { ReactNode } from "react";
import type {
  MessageCostPart,
  MessageCostRange,
  MessageCosts,
  MessageCostSummary,
} from "../../utils/message-costs";
import { counted, formatCost } from "../lib/usage-format";
import { cn } from "../lib/utils";
import { HelpTip } from "./ui/help-tip";
import { Meter } from "./ui/meter";
import { PendingValue } from "./ui/pending-value";
import { UsageSection } from "./usage-section";

const parts = {
  cacheRead: { label: "Rereading the conversation from the cache", color: "bg-accent" },
  cacheWrite: { label: "Saving new text to the cache", color: "bg-accent/65" },
  output: { label: "Writing answers and tool calls", color: "bg-accent/35" },
  input: { label: "Reading text that isn’t in the cache", color: "bg-muted-foreground/65" },
  other: { label: "Other, such as web searches", color: "bg-muted-foreground/35" },
} satisfies Record<MessageCostPart, { label: string; color: string }>;

const inThousands = (tokens: number) => `${tokens / 1_000}K`;
const rangeName = ({ from, to }: MessageCostRange) =>
  to === undefined
    ? `Over ${inThousands(from)}`
    : from === 0
      ? `Under ${inThousands(to)}`
      : `${from / 1_000}–${inThousands(to)}`;

/** What a message costs, by the size of its context, and what that cost is made of. */
export function MessageCostSection({
  costs,
  pending,
  withoutMessages,
}: {
  costs: MessageCosts;
  /** The numbers are still being read. Otherwise, a missing one doesn't exist. */
  pending: boolean;
  withoutMessages: readonly string[];
}) {
  const { total } = costs;
  /** `undefined` waits for a value, `null` leaves its place empty. */
  const known = <T,>(source: T | undefined, show: (source: T) => ReactNode) =>
    source === undefined ? (pending ? undefined : null) : show(source);
  const highest = Math.max(...costs.ranges.map((range) => range.costs?.typicalUsd ?? 0));
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 @5xl/usage:grid-cols-[3fr_2fr]">
      <UsageSection
        title="Cost per message"
        help="A message is everything from one prompt until the next, also when another agent sent it. A step is one response of the model."
        className="@container/costs"
      >
        <Lead
          value={known(total, ({ typicalUsd }) => formatCost(typicalUsd))}
          label="typical message"
          none={
            (costs.first ?? costs.expiredCache)
              ? "Every message is counted apart."
              : "No message has a known cost."
          }
        />
        <table className="mt-3 w-full flex-1 text-xs tabular-nums">
          <thead className="text-muted-foreground">
            <tr>
              <HeaderCell className="text-left">Context</HeaderCell>
              <th className="hidden w-full @xl/costs:table-cell" />
              <HeaderCell>Typical</HeaderCell>
              <HeaderCell>Average</HeaderCell>
              <HeaderCell>1 in 10 costs over</HeaderCell>
              <HeaderCell className={wideOnly}>Steps</HeaderCell>
              <HeaderCell className={wideOnly}>Messages</HeaderCell>
            </tr>
          </thead>
          <tbody>
            {costs.ranges.map((range) => {
              const cell = (show: (costs: MessageCostSummary) => ReactNode, width: string) => (
                <PendingValue className={width}>{known(range.costs, show)}</PendingValue>
              );
              return (
                <tr key={range.from} className="align-baseline @xl/costs:align-middle">
                  <th scope="row" className={cn(cellClassName, "text-left font-normal")}>
                    <span className="text-foreground">{rangeName(range)}</span>
                    {/* The cells beside it have one line, so this one can be wider than its column. */}
                    <span className="block w-0 @xl/costs:hidden">
                      {range.costs || pending
                        ? cell(
                            ({ messages, typicalSteps }) =>
                              `${counted(messages, "message")}, ${counted(typicalSteps, "step")}`,
                            "w-32 max-w-none",
                          )
                        : counted(0, "message")}
                    </span>
                  </th>
                  <td className={cn(cellClassName, "hidden pl-6! @xl/costs:table-cell")}>
                    <Meter
                      className="h-2.5"
                      value={range.costs && highest ? range.costs.typicalUsd / highest : undefined}
                    />
                  </td>
                  <td className={cn(cellClassName, "font-semibold text-foreground")}>
                    {cell(({ typicalUsd }) => formatCost(typicalUsd), "w-9")}
                  </td>
                  <td className={cellClassName}>
                    {cell(({ averageUsd }) => formatCost(averageUsd), "w-9")}
                  </td>
                  <td className={cellClassName}>
                    {cell(({ highUsd }) => formatCost(highUsd), "w-9")}
                  </td>
                  <td className={cn(cellClassName, wideOnly)}>
                    {cell(({ typicalSteps }) => typicalSteps.toLocaleString("en-US"), "w-3")}
                  </td>
                  <td className={cn(cellClassName, wideOnly)}>
                    {range.costs || pending
                      ? cell(({ messages }) => messages.toLocaleString("en-US"), "w-6")
                      : 0}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {withoutMessages.length > 0 && (
          <p className="mt-3 break-words text-xs text-muted-foreground select-text">
            Without {withoutMessages.join(", ")}, which doesn’t report where a message starts.
          </p>
        )}
      </UsageSection>
      <UsageSection title="What a message pays for">
        <Lead
          value={known(total, ({ averageUsd }) => formatCost(averageUsd))}
          label="average message"
          none={undefined}
        />
        <div
          aria-hidden="true"
          className="mt-4 mb-2 flex h-3 gap-0.5 overflow-hidden rounded-full bg-foreground/10"
        >
          {costs.parts.map(({ part, average }) => (
            <div
              key={part}
              className={cn(
                "transition-[width] duration-700 ease-out motion-reduce:transition-none",
                parts[part].color,
              )}
              style={{ width: `${(average?.share ?? 0) * 100}%` }}
            />
          ))}
        </div>
        <ul aria-label="What the average message pays for" className="text-xs">
          {costs.parts.map(({ part, average }) => (
            <li key={part} className={rowClassName}>
              <span className="flex min-w-0 items-baseline gap-2">
                <span
                  aria-hidden="true"
                  className={cn("size-2 shrink-0 rounded-full", parts[part].color)}
                />
                {parts[part].label}
              </span>
              <span className="text-right text-muted-foreground">
                <PendingValue className="w-9">
                  {known(average, ({ costUsd }) => formatCost(costUsd))}
                </PendingValue>
              </span>
              <span className="text-right font-medium">
                <PendingValue className="w-7">
                  {known(average, ({ share }) => `${Math.round(share * 100)}%`)}
                </PendingValue>
              </span>
            </li>
          ))}
        </ul>
        <h4 className="mt-5 pb-1 text-xs text-muted-foreground">Typical cost, counted apart</h4>
        <ul aria-label="Typical cost, counted apart" className="text-xs">
          {(
            [
              ["First message of a session", undefined, costs.first],
              [
                "Cache expired",
                "After a break, most of the context had to be saved to the cache again.",
                costs.expiredCache,
              ],
            ] as const
          ).map(([name, help, exception]) => (
            <li key={name} className={rowClassName}>
              <span className="flex items-center gap-1">
                {name}
                {help && <HelpTip subject={name} text={help} className="-my-1" />}
              </span>
              <span className="text-right text-muted-foreground">
                <PendingValue className="w-20">
                  {known(exception, ({ messages }) => counted(messages, "message")) ??
                    (pending ? undefined : counted(0, "message"))}
                </PendingValue>
              </span>
              <span className="text-right font-medium">
                <PendingValue className="w-9">
                  {known(exception, ({ typicalUsd }) => formatCost(typicalUsd))}
                </PendingValue>
              </span>
            </li>
          ))}
        </ul>
      </UsageSection>
    </div>
  );
}

function Lead({
  value,
  label,
  none,
}: {
  value: ReactNode;
  label: string;
  none: string | undefined;
}) {
  return (
    <p className="mt-1 flex min-h-9 items-baseline gap-2 text-3xl font-semibold tracking-tight tabular-nums">
      {value !== null && (
        <span className="min-w-[2.7em]">
          <PendingValue className="w-[2.6em]">{value}</PendingValue>
        </span>
      )}
      <span className="text-xs font-normal tracking-normal text-muted-foreground">
        {value === null ? none : label}
      </span>
    </p>
  );
}

const rowClassName =
  "grid grid-cols-[minmax(0,1fr)_auto_3rem] items-baseline gap-x-3 border-t border-border/60 py-2.5 tabular-nums";
/** In a narrow card, these are a second line under the row's name instead of columns. */
const wideOnly = "hidden @xl/costs:table-cell";
const cellClassName =
  "border-t border-border/60 py-2 pl-3 text-right whitespace-nowrap text-muted-foreground first:pl-0 @xl/costs:pl-6 @xl/costs:first:pl-0";

function HeaderCell({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <th
      scope="col"
      className={cn(
        "h-8 min-w-16 pl-3 text-right font-normal first:pl-0 @xl/costs:whitespace-nowrap @xl/costs:pl-6 @xl/costs:first:pl-0",
        className,
      )}
    >
      {children}
    </th>
  );
}
