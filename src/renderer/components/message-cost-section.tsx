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
import { MetaList } from "./ui/meta-list";
import { UsageSection, usageCardClassName } from "./usage-section";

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
  withoutMessages,
}: {
  costs: MessageCosts;
  withoutMessages: readonly string[];
}) {
  const { total, ranges, first, expiredCache } = costs;
  if (!total && !first && !expiredCache && !withoutMessages.length) return null;
  return (
    <UsageSection
      title="Cost per message"
      help="A message is everything from one prompt until the next, also when another agent sent it. A step is one response of the model."
    >
      {(total ?? first ?? expiredCache) && (
        <div className={usageCardClassName}>
          {total && <TypicalMessage costs={costs} total={total} />}
          {ranges.length > 0 && (
            <table className={tableClassName}>
              <thead className="text-muted-foreground">
                <tr className="align-bottom">
                  <HeaderCell className="w-[48%] text-left @xl:w-[26%]">Context</HeaderCell>
                  <HeaderCell>Typical</HeaderCell>
                  <HeaderCell>Average</HeaderCell>
                  <HeaderCell className="w-[20%]">1 in 10 costs over</HeaderCell>
                  <HeaderCell className={wideOnly}>Steps</HeaderCell>
                  <HeaderCell className={wideOnly}>Messages</HeaderCell>
                </tr>
              </thead>
              <tbody>
                {ranges.map((range) => (
                  <CostRow key={range.from} name={rangeName(range)} costs={range} />
                ))}
              </tbody>
            </table>
          )}
          {(first ?? expiredCache) && (
            <table className={tableClassName}>
              <caption className="px-4 pt-4 pb-2 text-left text-muted-foreground">
                {total ? "Not counted above" : "Typical cost"}
              </caption>
              <tbody>
                {first && <ExceptionRow name="First message of a session" costs={first} />}
                {expiredCache && (
                  <ExceptionRow
                    name="Cache expired"
                    help="After a break, most of the context had to be saved to the cache again."
                    costs={expiredCache}
                  />
                )}
              </tbody>
            </table>
          )}
        </div>
      )}
      {withoutMessages.length > 0 && (
        <p className="break-words text-xs text-muted-foreground select-text">
          Without {withoutMessages.join(", ")}, which doesn’t report where a message starts.
        </p>
      )}
    </UsageSection>
  );
}

function TypicalMessage({ costs, total }: { costs: MessageCosts; total: MessageCostSummary }) {
  return (
    <div className="grid grid-cols-1 gap-x-8 gap-y-5 border-b border-border/60 p-4 @xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="grid content-start gap-0.5">
        <p className="text-xs text-muted-foreground">Typical message</p>
        <p className="text-3xl font-semibold tracking-tight tabular-nums">
          {formatCost(total.typicalUsd)}
        </p>
        <MetaList
          className="text-xs text-muted-foreground tabular-nums"
          items={[
            counted(total.messages, "message"),
            `typically ${counted(total.typicalSteps, "step")}`,
          ]}
        />
      </div>
      <div className="grid content-start gap-2.5 text-xs">
        <p className="flex justify-between gap-3">
          <span className="text-muted-foreground">Average message</span>
          <span className="font-medium tabular-nums">{formatCost(total.averageUsd)}</span>
        </p>
        <div aria-hidden="true" className="flex h-2 gap-0.5 overflow-hidden rounded-full">
          {costs.parts.map(({ part, share }) => (
            <div key={part} className={parts[part].color} style={{ width: `${share * 100}%` }} />
          ))}
        </div>
        <ul aria-label="What the average message pays for" className="grid gap-1.5">
          {costs.parts.map(({ part, costUsd, share }) => (
            <li key={part} className="grid grid-cols-[auto_1fr_auto_2.5rem] items-baseline gap-x-2">
              <span aria-hidden="true" className={cn("size-2 rounded-full", parts[part].color)} />
              <span className="min-w-0">{parts[part].label}</span>
              <span className="text-muted-foreground tabular-nums">{formatCost(costUsd)}</span>
              <span className="text-right tabular-nums">{Math.round(share * 100)}%</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// The two tables have the same columns, so their numbers line up.
const tableClassName = "w-full table-fixed text-xs tabular-nums";
const edges = "px-1 first:pl-4 last:pr-4 @xl:px-2 @max-xl:nth-4:pr-4";
/** On a phone, these are a second line under the row's name instead of columns. */
const wideOnly = "hidden @xl:table-cell";
const cellClassName = cn("border-t border-border/60 py-2 text-right text-muted-foreground", edges);
const typicalClassName = cn(cellClassName, "font-semibold text-foreground");

function HeaderCell({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <th scope="col" className={cn("pt-3 pb-2 text-right font-normal", edges, className)}>
      {children}
    </th>
  );
}

function RowName({
  name,
  help,
  facts,
  className,
}: {
  name: string;
  help?: string | undefined;
  facts: string;
  className?: string;
}) {
  return (
    <th
      scope="row"
      className={cn(cellClassName, "text-left font-normal text-foreground", className)}
    >
      <span className="inline-flex items-center gap-1">
        {name}
        {help && <HelpTip subject={name} text={help} className="-my-1" />}
      </span>
      {/* The cells beside it have one line, so this one can be wider than its column. */}
      <span className="block whitespace-nowrap text-muted-foreground @xl:hidden">{facts}</span>
    </th>
  );
}

function CostRow({ name, costs }: { name: string; costs: MessageCostSummary }) {
  return (
    <tr className="align-baseline">
      <RowName
        name={name}
        facts={`${counted(costs.messages, "message")}, ${counted(costs.typicalSteps, "step")}`}
      />
      <td className={typicalClassName}>{formatCost(costs.typicalUsd)}</td>
      <td className={cellClassName}>{formatCost(costs.averageUsd)}</td>
      <td className={cellClassName}>{formatCost(costs.highUsd)}</td>
      <td className={cn(cellClassName, wideOnly)}>{costs.typicalSteps.toLocaleString("en-US")}</td>
      <td className={cn(cellClassName, wideOnly)}>{costs.messages.toLocaleString("en-US")}</td>
    </tr>
  );
}

function ExceptionRow({
  name,
  help,
  costs,
}: {
  name: string;
  help?: string;
  costs: MessageCostSummary;
}) {
  return (
    <tr className="align-baseline">
      <RowName
        name={name}
        help={help}
        facts={counted(costs.messages, "message")}
        className="w-[48%] @xl:w-[26%]"
      />
      <td className={typicalClassName}>{formatCost(costs.typicalUsd)}</td>
      <td className={cellClassName} />
      <td className={cn(cellClassName, "w-[20%]")} />
      <td className={cn(cellClassName, wideOnly)} />
      <td className={cn(cellClassName, wideOnly)}>{costs.messages.toLocaleString("en-US")}</td>
    </tr>
  );
}
