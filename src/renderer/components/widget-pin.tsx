import { useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import type { WidgetAttachment } from "../../contracts/widgets/widget-attachment";
import { RootStore } from "../stores/RootStore";
import { IconButton } from "./ui/icon-button";
import { PinIcon } from "./ui/icons";

export const WidgetPin = observer(function WidgetPin({
  lineageId,
  title,
  attachment,
}: {
  lineageId: ArtifactLineageId;
  title: string;
  attachment?: WidgetAttachment;
}) {
  const root = useStore(RootStore);
  const store = root.widgetAttachmentStore;
  const directory = root.widgetDirectoryStore;
  const navigator = root.workspaceNavigatorStore;
  const [busy, setBusy] = useState(false);
  const label = attachment ? `Unpin ${title}` : `Pin ${title}`;
  const scope = attachment?.target.kind;
  const suffix =
    scope === "global"
      ? " everywhere"
      : scope === "project-chats"
        ? " in all Project Chats"
        : scope === "project-sessions"
          ? " in all Project Sessions"
          : "";
  const widget =
    directory.selected?.lineageId === lineageId ? directory.selected : directory.find(lineageId);
  const historical = !attachment && widget && widget.revision !== widget.latestRevision;
  const unavailable = !attachment && !directory.context?.session;
  const toggle = async () => {
    setBusy(true);
    try {
      if (attachment) await navigator.unpinWidget(attachment.id);
      else await store.pin(lineageId);
    } catch (cause) {
      root.toastStore.show({
        tone: "error",
        title: attachment ? "Widget not unpinned" : "Widget not pinned",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    } finally {
      setBusy(false);
    }
  };
  return (
    <IconButton
      tooltip={
        historical
          ? "Only the latest revision can be pinned"
          : unavailable
            ? "Open a conversation to pin this widget"
            : label + suffix
      }
      ariaLabel={label}
      className="size-8"
      disabled={busy || historical || unavailable}
      onClick={() => void toggle()}
    >
      <PinIcon pinned={!!attachment} />
    </IconButton>
  );
});
