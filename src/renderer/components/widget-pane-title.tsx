import { useState, type ReactNode } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import type { WidgetAttachment } from "../../contracts/widgets/widget-attachment";
import { RootStore } from "../stores/RootStore";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { ArrowLeftIcon, CheckIcon, ChevronIcon } from "./ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { WidgetPin } from "./widget-pin";

export const WidgetPaneTitle = observer(function WidgetPaneTitle({
  lineageId,
  title,
  attachment,
  actions,
}: {
  lineageId: ArtifactLineageId;
  title: string;
  attachment?: WidgetAttachment;
  actions?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useStore(RootStore);
  const store = root.widgetAttachmentStore;
  const navigator = root.workspaceNavigatorStore;
  return (
    <div data-widget-options className="flex min-w-0 flex-1 cursor-default items-center gap-1">
      <IconButton tooltip="Back to widgets" onClick={() => navigator.showWidgetDirectory()}>
        <ArrowLeftIcon />
      </IconButton>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          variant="ghost"
          size="sm"
          aria-label={`Choose widget: ${title}`}
          aria-haspopup="menu"
          data-tooltip={title}
          className="min-w-0 flex-1 justify-start gap-1 px-1 text-sm text-foreground [&_svg]:shrink-0"
        >
          <span className="truncate">{title}</span>
          <ChevronIcon />
        </PopoverTrigger>
        <PopoverContent
          role="menu"
          aria-label="Choose widget"
          align="start"
          className="max-h-80 w-64 overflow-y-auto p-1"
        >
          {[...store.availableTabWidgets, ...root.widgetDirectoryStore.recent].map((item) => {
            const label = "slot" in item ? store.title(item) : item.title;
            const selected = item.lineageId === lineageId;
            return (
              <Button
                key={item.lineageId}
                role="menuitemradio"
                aria-checked={selected}
                variant="ghost"
                size="sm"
                className="w-full min-w-0 justify-start gap-2 px-2"
                data-tooltip={label}
                onClick={() => {
                  if ("slot" in item) navigator.showWidget(item.id);
                  else navigator.showWidgetDirectory(item);
                  setOpen(false);
                }}
              >
                <span className="size-4 shrink-0">{selected && <CheckIcon />}</span>
                <span className="truncate">{label}</span>
              </Button>
            );
          })}
          <Button
            role="menuitem"
            variant="ghost"
            size="sm"
            className="w-full justify-start gap-2 px-2"
            onClick={() => {
              navigator.showWidgetDirectory();
              setOpen(false);
            }}
          >
            <ArrowLeftIcon />
            All widgets
          </Button>
        </PopoverContent>
      </Popover>
      <WidgetPin lineageId={lineageId} title={title} attachment={attachment} />
      {actions}
    </div>
  );
});
