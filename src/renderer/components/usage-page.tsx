import { useEffect, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { PlanLimit } from "../../contracts/models/plan-usage";
import { formatRelativeSessionTime } from "../../utils/format-relative-session-time";
import { RootStore } from "../stores/RootStore";
import type { PlanUsageStore } from "../stores/PlanUsageStore";
import { Callout } from "./ui/callout";
import { NavItem } from "./ui/nav-item";
import { Select } from "./ui/select";
import { IconButton } from "./ui/icon-button";
import { GaugeIcon, ClockIcon, ReloadIcon } from "./ui/icons";
import { Link } from "./ui/link";
import { LoadingSpinner } from "./ui/loading-state";
import { cn } from "../lib/utils";
import { ShortTime } from "./ui/short-time";
import { TokenUsagePanel } from "./token-usage-panel";

const sections = [
  { id: "limits", label: "Limits", icon: <GaugeIcon /> },
  { id: "tokens", label: "Tokens", icon: <ClockIcon /> },
] as const;

export const UsagePage = observer(function UsagePage() {
  const { planUsageStore: store } = useStore(RootStore);
  useEffect(() => {
    store.open();
    return () => store.close();
  }, [store]);
  const limits = store.view === "limits";
  return (
    <section
      aria-label="Plan usage"
      className="grid h-full min-h-0 min-w-0 grid-cols-[252px_minmax(0,1fr)] max-[620px]:grid-cols-1 max-[620px]:grid-rows-[auto_minmax(0,1fr)] phone:grid-cols-1 phone:grid-rows-[auto_minmax(0,1fr)]"
    >
      <div className="hidden border-b border-border px-4 py-2 max-[620px]:block phone:block">
        <Select
          aria-label="Usage section"
          value={store.view}
          className="touch:h-11 touch:text-base"
          onChange={(event) => store.show(event.target.value === "limits" ? "limits" : "tokens")}
        >
          {sections.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      </div>
      <aside className="min-h-0 overflow-y-auto border-r border-border/65 bg-sidebar px-3.5 py-5 max-[620px]:hidden phone:hidden">
        <h1 className="mb-3 px-2.5 text-lg font-bold tracking-tight">Usage</h1>
        <nav aria-label="Usage pages" className="grid gap-0.5">
          {sections.map(({ id, label, icon }) => (
            <NavItem
              key={id}
              className="px-2.5"
              active={store.view === id}
              icon={icon}
              label={label}
              onClick={() => store.show(id)}
            />
          ))}
        </nav>
      </aside>
      <div key={store.view} className="min-h-0 min-w-0 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="mx-auto max-w-4xl px-8 py-8 pb-16 max-[620px]:px-4 max-[620px]:py-4 phone:pb-safe-4">
          <header className="mb-5 flex items-center justify-between gap-3">
            <h2 className="text-xl font-semibold">{limits ? "Account limits" : "Token usage"}</h2>
            <IconButton
              tooltip="Refresh"
              disabled={store.loading}
              onClick={() => void store.refresh()}
            >
              <ReloadIcon />
            </IconButton>
          </header>
          {limits ? (
            <PlanLimits store={store} />
          ) : (
            <TokenUsagePanel store={store.tokenUsageStore} />
          )}
        </div>
      </div>
    </section>
  );
});

const PlanLimits = observer(function PlanLimits({ store }: { store: PlanUsageStore }) {
  // The age is worked out on every render; this keeps it moving while nothing else changes.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const { entries, error, loading } = store;
  return (
    <div className="grid grid-cols-1 gap-6">
      {error && <Callout variant="error">{error}</Callout>}
      {entries.map(({ id, name, page, usage, reading }) => (
        <section key={id} aria-label={name} className="grid min-w-0 gap-2">
          <div className="flex min-h-5 items-center justify-between gap-3 text-xs">
            <h3 className="break-words text-sm font-semibold">{name}</h3>
            {reading || !usage ? (
              <LoadingSpinner label={`Reading ${name} usage`} />
            ) : page && usage.status === "unavailable" ? (
              <Link href={page} target="_blank" rel="noreferrer" className="font-normal">
                Manage usage
              </Link>
            ) : (
              <span className="text-muted-foreground tabular-nums">
                {usage.status === "read" ? "Updated" : "Checked"}{" "}
                {formatRelativeSessionTime(new Date(usage.readAt).toISOString()).toLowerCase()}
              </span>
            )}
          </div>
          {usage?.status === "read" && (
            <>
              <ul className="grid grid-cols-1 divide-y divide-border/70 rounded-xl border border-border bg-card px-4">
                {usage.limits.map((limit, index) => (
                  <LimitRow key={index} limit={limit} />
                ))}
              </ul>
              {usage.account && (
                <div className="grid gap-0.5 text-xs text-muted-foreground">
                  {usage.account.name && (
                    <p className="select-text break-words">{usage.account.name}</p>
                  )}
                  <p>{usage.account.note}</p>
                </div>
              )}
            </>
          )}
          {usage?.status === "unavailable" && (
            <div className="grid gap-0.5 text-xs">
              <p>Usage unavailable</p>
              <p className="select-text break-words text-muted-foreground">{usage.reason}</p>
            </div>
          )}
        </section>
      ))}
      {!entries.length &&
        !error &&
        (loading ? (
          <LoadingSpinner label="Reading plan usage" />
        ) : (
          <p className="text-xs text-muted-foreground">No plan limits to show.</p>
        ))}
    </div>
  );
});

function LimitRow({ limit: { name, scope, usedPercent, resetsAt } }: { limit: PlanLimit }) {
  return (
    <li className="grid gap-2 py-3 text-xs">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 break-words font-medium">
          {name}
          {scope && <span className="ml-1 font-normal text-muted-foreground"> {scope}</span>}
        </span>
        <span className="shrink-0 font-medium tabular-nums">{Math.round(usedPercent)}% used</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full",
            usedPercent >= 100 ? "bg-destructive" : usedPercent >= 90 ? "bg-warning" : "bg-accent",
          )}
          style={{ width: Math.min(100, usedPercent) + "%" }}
        />
      </div>
      {resetsAt && (
        <span className="text-muted-foreground">
          Resets <ShortTime at={resetsAt} />
        </span>
      )}
    </li>
  );
}
