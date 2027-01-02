import { useEffect, useRef, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { ProjectWidget } from "../../contracts/artifacts/artifact-lineage";
import type { WidgetAttachment } from "../../contracts/widgets/widget-attachment";
import { formatRelativeSessionTime } from "../../utils/format-relative-session-time";
import { RootStore } from "../stores/RootStore";
import { Button } from "./ui/button";
import { WidgetIcon } from "./ui/icons";
import { WidgetPin } from "./widget-pin";

export const WidgetDirectoryRow = observer(function WidgetDirectoryRow({
  item,
}: {
  item: ProjectWidget | WidgetAttachment;
}) {
  const root = useStore(RootStore);
  const directory = root.widgetDirectoryStore;
  const store = root.widgetAttachmentStore;
  const navigator = root.workspaceNavigatorStore;
  const attachment = "slot" in item ? item : undefined;
  const { lineageId } = item;
  const widget = "slot" in item ? directory.find(lineageId) : item;
  const artifact = "slot" in item ? store.artifacts.get(lineageId) : directory.snapshot(item);
  const title = artifact?.title ?? widget?.title ?? lineageId;
  const published = (attachment && store.publishedAt.get(lineageId)) || widget?.publishedAt;
  const time = published && formatRelativeSessionTime(published, root.sidebarStore.now);
  const thumbnail = useRef<HTMLSpanElement>(null);
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    const element = thumbnail.current;
    if (!widget || attachment || artifact || !element || !window.IntersectionObserver) return;
    const controller = new AbortController();
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      // A missing capture never prevents opening the actual widget.
      void directory
        .preview(widget, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) setPreview(data);
        })
        .catch(() => {});
    });
    observer.observe(element);
    return () => {
      controller.abort();
      observer.disconnect();
    };
  }, [directory, widget, attachment, artifact]);
  const image = artifact?.payload.preview?.data ?? preview;
  const description = (artifact?.description ?? widget?.description)?.trim();
  const kind = attachment?.hidden
    ? "Hidden"
    : attachment?.target.kind === "global"
      ? "Global widget"
      : description && description.length <= 20
        ? description
        : artifact?.payload.runtime
          ? "Runtime widget"
          : "Widget";
  return (
    <div className="mx-2 flex min-w-0 items-center rounded-lg pr-1 hover:bg-sidebar-hover focus-within:bg-sidebar-hover">
      <Button
        variant="ghost"
        className="h-auto min-w-0 flex-1 justify-start gap-3 px-2 py-1.5 text-left text-foreground hover:bg-transparent @max-[260px]:gap-2"
        data-tooltip={title}
        aria-label={title}
        onClick={() =>
          "slot" in item ? navigator.showWidget(item.id) : navigator.showWidgetDirectory(item)
        }
      >
        <span
          ref={thumbnail}
          className="grid h-10 w-12 shrink-0 place-items-center overflow-hidden rounded-md border border-border bg-muted text-muted-foreground @max-[260px]:size-8"
        >
          {image ? (
            <img
              data-slot="widget-thumbnail"
              alt=""
              className="size-full object-contain"
              src={`data:image/png;base64,${image}`}
            />
          ) : (
            <WidgetIcon />
          )}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium">{title}</span>
          <span className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">
            {kind}
            {time && ` · ${time}`}
          </span>
        </span>
      </Button>
      <WidgetPin lineageId={lineageId} title={title} attachment={attachment} />
    </div>
  );
});
