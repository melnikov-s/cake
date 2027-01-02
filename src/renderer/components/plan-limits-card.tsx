import { useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import { formatRelativeSessionTime } from "../../utils/format-relative-session-time";
import { formatTimeUntil } from "../../utils/plan-resets";
import { useIntegrationIdentity } from "../lib/use-integration-identity";
import { cn } from "../lib/utils";
import type { PlanLimitFrame, PlanUsageStore } from "../stores/PlanUsageStore";
import { RootStore } from "../stores/RootStore";
import { HelpTip } from "./ui/help-tip";
import { IntegrationIcon } from "./ui/integration-icon";
import { Link } from "./ui/link";
import { LoadingSpinner } from "./ui/loading-state";
import { Meter, type MeterTone } from "./ui/meter";
import { PendingValue } from "./ui/pending-value";
import { ShortTime } from "./ui/short-time";
import { usageCardClassName } from "./usage-section";

/** The agent on the left, as wide in the chart of the resets. */
export const agentColumnClassName = "@4xl/usage:grid-cols-[13rem_minmax(0,1fr)]";

export const limitTone = (usedPercent: number | undefined): MeterTone =>
  usedPercent === undefined || usedPercent < 90
    ? "accent"
    : usedPercent < 100
      ? "warning"
      : "destructive";

/** Codex runs through Pi or its own integration, and has one row for both. */
const integrationOf = (id: string) => (id === "openai-codex" ? "cake.codex" : id);

/** One agent with all its limits side by side, before and after it answers. */
export const PlanLimitsCard = observer(function PlanLimitsCard({
  entry: { id, name, page, usage, limits, hasAccount, reading },
  now,
}: {
  entry: PlanUsageStore["entries"][number];
  now: number;
}) {
  const integration = useIntegrationIdentity(
    useStore(RootStore).modelCatalogStore.integrations,
    integrationOf(id),
  );
  // Answers that were there when the page opened are shown at once. Later ones fill their bars.
  const [first] = useState(usage);
  const account = usage?.status === "read" ? usage.account : undefined;
  return (
    <section
      aria-label={name}
      aria-busy={reading}
      className={cn(
        usageCardClassName,
        "grid grid-cols-1 gap-x-8 gap-y-5 p-6 phone:p-4",
        agentColumnClassName,
      )}
    >
      <header className="flex items-start justify-between gap-x-4 @4xl/usage:flex-col @4xl/usage:justify-start @4xl/usage:gap-y-1">
        <div className="grid min-w-0 gap-1">
          <h3 className="flex min-h-6 min-w-0 items-center gap-2 text-base font-semibold">
            {integration && (
              <IntegrationIcon decorative integration={integration} className="size-5" />
            )}
            <span className="min-w-0 break-words">{name}</span>
          </h3>
          {(account ?? (!usage && hasAccount)) && (
            <p className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <PendingValue className="w-36">
                {account && (
                  <>
                    <span className="min-w-0 select-text [overflow-wrap:anywhere]">
                      {account.name ?? "Account"}
                    </span>
                    <HelpTip subject={`${name} account`} text={account.note} className="-my-1" />
                  </>
                )}
              </PendingValue>
            </p>
          )}
        </div>
        <div className="flex h-6 shrink-0 items-center text-xs text-muted-foreground tabular-nums">
          {reading || !usage ? (
            <LoadingSpinner label={`Reading ${name} usage`} />
          ) : (
            `${usage.status === "read" ? "Updated" : "Checked"} ${formatRelativeSessionTime(new Date(usage.readAt).toISOString(), now).toLowerCase()}`
          )}
        </div>
      </header>
      {usage?.status === "unavailable" ? (
        <div className="grid content-start gap-1 text-xs">
          <p className="text-sm font-medium">Usage unavailable</p>
          <p className="select-text break-words text-muted-foreground">{usage.reason}</p>
          {page && (
            <Link href={page} target="_blank" rel="noreferrer" className="w-fit">
              Manage usage
            </Link>
          )}
        </div>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(12.5rem,100%),1fr))] gap-x-6 gap-y-6">
          {limits.map((limit, index) => (
            <LimitBlock key={index} agent={name} limit={limit} fills={usage !== first} now={now} />
          ))}
        </ul>
      )}
    </section>
  );
});

function LimitBlock({
  agent,
  limit: { name, scope, usedPercent, resetsAt },
  fills,
  now,
}: {
  agent: string;
  limit: PlanLimitFrame;
  fills: boolean;
  now: number;
}) {
  const tone = limitTone(usedPercent);
  return (
    <li className="@container/limit grid min-w-0 grid-cols-1 content-start gap-2 text-xs">
      <p className="min-w-0 truncate" data-tooltip={[name, scope].filter(Boolean).join(" ")}>
        <PendingValue className="w-24">
          {name && (
            <>
              <span className="font-medium">{name}</span>
              {scope && <span className="text-muted-foreground"> {scope}</span>}
            </>
          )}
        </PendingValue>
      </p>
      <p
        className={cn(
          "flex items-baseline gap-1.5 text-4xl font-semibold tracking-tight tabular-nums",
          tone === "warning" && "text-warning",
          tone === "destructive" && "text-destructive",
        )}
      >
        <PendingValue className="w-[1.9em]">
          {usedPercent === undefined ? undefined : (
            <>
              <span>{Math.round(usedPercent)}%</span>
              <span className="text-sm font-normal tracking-normal text-muted-foreground">
                used
              </span>
            </>
          )}
        </PendingValue>
      </p>
      <Meter
        className="h-3"
        label={[agent, name, scope].filter(Boolean).join(" ")}
        value={usedPercent === undefined ? undefined : usedPercent / 100}
        tone={tone}
        fills={fills}
      />
      {/* Its height stays when nothing of a limit is used and it names no reset. */}
      <p className="flex min-h-[2lh] flex-col text-muted-foreground tabular-nums @2xs/limit:min-h-[1lh] @2xs/limit:flex-row @2xs/limit:justify-between @2xs/limit:gap-3">
        <PendingValue className="w-28">
          {usedPercent === undefined ? undefined : resetsAt === undefined ? null : (
            <>
              <span>Resets {formatTimeUntil(Date.parse(resetsAt), now)}</span>
              <ShortTime at={resetsAt} />
            </>
          )}
        </PendingValue>
      </p>
    </li>
  );
}
