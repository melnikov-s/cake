import { createContext, useContext, useEffect } from "react";
import { observer } from "r-state-tree/react";
import type { HelperChange, SettingsHelperStore } from "../../stores/SettingsHelperStore";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

export const SettingsHelperContext = createContext<SettingsHelperStore | undefined>(undefined);

/** What the little guy changed at this control for the last request. */
export function useSettingChange(targetId: string | undefined): HelperChange | undefined {
  return useContext(SettingsHelperContext)?.changeAt(targetId);
}

export const UndoChange = observer(function UndoChange({
  change,
  className,
}: {
  change: HelperChange;
  className?: string;
}) {
  const helper = useContext(SettingsHelperContext);
  return (
    <span className={cn("flex min-w-0 shrink-0 items-center gap-1.5", className)}>
      {change.problem ? (
        <span role="status" className="text-xs text-muted-foreground">
          {change.problem}
        </span>
      ) : (
        <Button
          data-undo
          variant="outline"
          size="sm"
          className="animate-arrive text-accent"
          aria-label={`Undo ${change.settings.map(({ label }) => label).join(", ")}`}
          onClick={() => void helper?.undo(change.id)}
        >
          Undo
        </Button>
      )}
    </span>
  );
});

/** Undo beside a control that the little guy just changed. */
export const SettingsChangeMark = observer(function SettingsChangeMark({
  targetId,
  className,
}: {
  targetId: string | undefined;
  className?: string;
}) {
  const helper = useContext(SettingsHelperContext);
  const change = useSettingChange(targetId);
  useEffect(() => {
    if (targetId) return helper?.mark(targetId);
  }, [helper, targetId]);
  return change ? <UndoChange change={change} className={className} /> : null;
});
