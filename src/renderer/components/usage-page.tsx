import { useEffect } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { PlanLimitsPanel } from "./plan-limits-panel";
import { TokenUsageControls } from "./token-usage-controls";
import { TokenUsagePanel } from "./token-usage-panel";
import { IconButton } from "./ui/icon-button";
import { ReloadIcon } from "./ui/icons";
import { LoadingSpinner } from "./ui/loading-state";
import { PaneTabs } from "./ui/pane-tabs";
import { cn } from "../lib/utils";

const tabs = [
  { id: "limits", title: "Account limits" },
  { id: "tokens", title: "Token usage" },
];
const panelId = "usage-panel";

export const UsagePage = observer(function UsagePage() {
  const { planUsageStore: store } = useStore(RootStore);
  useEffect(() => {
    store.open();
    return () => store.close();
  }, [store]);
  const tokens = store.view === "tokens";
  const updating = tokens && store.loading && store.tokenUsageStore.report !== undefined;
  return (
    <section aria-label="Plan usage" className="flex h-full min-h-0 min-w-0 flex-col">
      <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-2 gap-y-2 border-b border-border/65 px-8 py-2 max-[620px]:px-4 phone:py-1.5">
        <PaneTabs
          id="usage"
          label="Usage"
          items={tabs}
          value={store.view}
          panelId={panelId}
          className="mr-auto -ml-2.5 w-auto max-[620px]:ml-0 border-b-0 bg-transparent p-0"
          onValueChange={(view) => store.show(view === "tokens" ? "tokens" : "limits")}
        />
        {tokens && (
          <div className="flex items-center gap-2 max-[620px]:order-last max-[620px]:w-full">
            <TokenUsageControls store={store.tokenUsageStore} />
          </div>
        )}
        <IconButton
          tooltip="Refresh"
          disabled={store.loading}
          // The spinner stays readable; a disabled button is dimmed.
          className={cn("-mr-1.5", updating && "disabled:opacity-100")}
          onClick={() => void store.refresh()}
        >
          {updating ? <LoadingSpinner label="Updating" /> : <ReloadIcon />}
        </IconButton>
      </header>
      <div
        key={store.view}
        id={panelId}
        role="tabpanel"
        aria-labelledby={`usage-${store.view}`}
        data-slot="usage-scroll"
        className="min-h-0 min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
      >
        <div className="@container/usage mx-auto max-w-[110rem] px-8 py-6 max-[620px]:px-4 max-[620px]:py-4 phone:pb-safe-4">
          {tokens ? (
            <TokenUsagePanel store={store.tokenUsageStore} />
          ) : (
            <PlanLimitsPanel store={store} />
          )}
        </div>
      </div>
    </section>
  );
});
