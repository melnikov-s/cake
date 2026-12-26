import { observer } from "r-state-tree/react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { CloseIcon } from "@/components/ui/icons";
import type { ProjectChatScrollNavigatorStore } from "../stores/ProjectChatScrollNavigatorStore";

/** The chat stays readable without its section index, so this stays small and can be closed. */
export const SectionIndexNotice = observer(function SectionIndexNotice({
  navigator,
}: {
  navigator: ProjectChatScrollNavigatorStore;
}) {
  if (!navigator.notice) return null;
  return (
    <div
      role="status"
      className="flex items-center gap-1 rounded-md border border-border bg-card py-0.5 pe-0.5 ps-2.5 text-xs text-muted-foreground shadow-2xs"
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{navigator.notice}</span>
      {navigator.indexError && (
        <Button
          size="sm"
          variant="ghost"
          aria-label="Retry section index"
          onClick={() => navigator.retryIndex()}
        >
          Retry
        </Button>
      )}
      <IconButton tooltip="Dismiss" onClick={() => navigator.dismissNotice()}>
        <CloseIcon size={14} />
      </IconButton>
    </div>
  );
});
