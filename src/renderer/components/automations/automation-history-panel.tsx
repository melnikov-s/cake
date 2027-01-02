import { useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../../stores/RootStore";
import { Button } from "../ui/button";
import { ArrowLeftIcon } from "../ui/icons";
import { AutomationRuns } from "./automation-runs";

/** The way back to the list, above what is open in its place. */
export function AutomationListCrumb({ onBack }: { onBack(): void }) {
  return (
    <Button variant="ghost" size="sm" iconSize="inline" className="-ml-2 gap-1.5" onClick={onBack}>
      <ArrowLeftIcon />
      Automations
    </Button>
  );
}

export const AutomationHistoryPanel = observer(function AutomationHistoryPanel() {
  const { automationsStore: store } = useStore(RootStore);
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  return (
    <div
      ref={setScroller}
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3.5 pt-2 pb-safe-4"
    >
      <div>
        <AutomationListCrumb onBack={() => store.showList()} />
      </div>
      <h2 className="text-sm font-semibold">Run history</h2>
      <AutomationRuns scroller={scroller} named />
    </div>
  );
});
