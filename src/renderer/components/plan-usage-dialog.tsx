import { useEffect, useId, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { PlanLimit } from "../../contracts/models/plan-usage";
import { formatRelativeSessionTime } from "../../utils/format-relative-session-time";
import { RootStore } from "../stores/RootStore";
import type { PlanUsageStore } from "../stores/PlanUsageStore";
import { Callout } from "./ui/callout";
import { DialogBackdrop, DialogContent, DialogTitle } from "./ui/dialog";
import { IconButton } from "./ui/icon-button";
import { CloseIcon, ContextRingIcon, ReloadIcon } from "./ui/icons";
import { Link } from "./ui/link";
import { LoadingSpinner } from "./ui/loading-state";
import { SegmentedControlButton, SegmentedControlGroup } from "./ui/segmented-control";
import { ShortTime } from "./ui/short-time";
import { TokenUsagePanel } from "./token-usage-panel";

export const PlanUsageDialog = observer(function PlanUsageDialog() {
  const { planUsageStore } = useStore(RootStore);
  return planUsageStore.visible ? <PlanUsagePanel store={planUsageStore} /> : null;
});

const PlanUsagePanel = observer(function PlanUsagePanel({ store }: { store: PlanUsageStore }) {
  const titleId = useId();
  // The age is worked out on every render; this keeps it moving while nothing else changes.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  // Read before the dialog takes the focus, to give it back.
  const [previous] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    },
    [previous],
  );
  const { loading } = store;
  return (
    <DialogBackdrop aria-labelledby={titleId} onClose={() => store.close()}>
      <DialogContent className="flex max-h-[85dvh] max-w-md flex-col overflow-hidden p-0 phone:p-0">
        <header className="flex items-center justify-between gap-3 px-4 pt-3 pb-1">
          <DialogTitle id={titleId}>Plan usage</DialogTitle>
          <div className="flex items-center gap-1">
            <IconButton tooltip="Refresh" disabled={loading} onClick={() => void store.refresh()}>
              <ReloadIcon />
            </IconButton>
            <IconButton autoFocus tooltip="Close" onClick={() => store.close()}>
              <CloseIcon />
            </IconButton>
          </div>
        </header>
        <SegmentedControlGroup aria-label="View" className="mx-4 mt-2 shrink-0 self-start">
          <SegmentedControlButton
            active={store.view === "limits"}
            onClick={() => store.show("limits")}
          >
            Limits
          </SegmentedControlButton>
          <SegmentedControlButton
            active={store.view === "tokens"}
            onClick={() => store.show("tokens")}
          >
            Tokens
          </SegmentedControlButton>
        </SegmentedControlGroup>
        {store.view === "limits" ? (
          <PlanLimits store={store} />
        ) : (
          <TokenUsagePanel store={store.tokenUsageStore} />
        )}
      </DialogContent>
    </DialogBackdrop>
  );
});

const PlanLimits = observer(function PlanLimits({ store }: { store: PlanUsageStore }) {
  const { entries, error, loading } = store;
  return (
    <div className="grid min-h-0 gap-4 overflow-y-auto px-4 pt-3 pb-4">
      {error && <Callout variant="error">{error}</Callout>}
      {entries.map(({ id, name, page, usage, reading }) => (
        <section key={id} aria-label={name} className="grid gap-2">
          <div className="flex min-h-5 items-center justify-between gap-3 text-xs">
            <h3 className="font-medium">{name}</h3>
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
              <ul className="grid gap-2">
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
    <li className="grid gap-0.5 text-xs">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 break-words">
          {name}
          {scope && <span className="ml-1 text-muted-foreground"> {scope}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 self-start tabular-nums">
          <ContextRingIcon percent={usedPercent} />
          {Math.round(usedPercent)}% used
        </span>
      </div>
      {resetsAt && (
        <span className="text-muted-foreground">
          Resets <ShortTime at={resetsAt} />
        </span>
      )}
    </li>
  );
}
