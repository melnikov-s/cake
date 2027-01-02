import { useEffect, useState } from "react";
import { observer } from "r-state-tree/react";
import type { WidgetAttachment as Attachment } from "../../contracts/widgets/widget-attachment";
import type { ArtifactNavigationContext } from "../../contracts/artifacts/artifact-navigation-context";
import type { WidgetAttachmentStore } from "../stores/WidgetAttachmentStore";
import type { InlineWidgetStore } from "../stores/InlineWidgetStore";
import { WidgetArtifact } from "./widget-artifact";
import { Button } from "./ui/button";
import { useWidgetPlacement } from "./widget-placement";
import { Callout } from "./ui/callout";
import { LoadingState } from "./ui/loading-state";
import { Popover, PopoverContent, PopoverIconTrigger } from "./ui/popover";
import { GripIcon, SettingsIcon } from "./ui/icons";
import { WidgetPaneActions, WidgetPaneView, type WidgetPaneSource } from "./widget-pane-view";
import { WidgetPaneTitle } from "./widget-pane-title";
import { cn } from "../lib/utils";

export const WidgetAttachment = observer(function WidgetAttachment({
  attachment,
  store,
  widgets,
  session,
  linked = false,
}: {
  attachment: Attachment;
  store: WidgetAttachmentStore;
  widgets: InlineWidgetStore;
  session: ArtifactNavigationContext["session"];
  /** Whether that conversation has its own link to the widget. Only the Widgets tab needs it. */
  linked?: boolean;
}) {
  const placement = useWidgetPlacement();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [fullscreen, setFullscreen] = useState(false);
  const artifact = store.artifacts.get(attachment.lineageId);
  const loadError = store.errors.get(attachment.lineageId);
  useEffect(() => {
    if (!attachment.hidden) void store.load(attachment.lineageId);
  }, [store, attachment.lineageId, attachment.hidden]);
  const perform = (action: () => Promise<void>) => {
    setPending(true);
    setError(undefined);
    void action()
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setPending(false));
  };
  const title = artifact?.title ?? attachment.id;
  const source: WidgetPaneSource | undefined = artifact && {
    artifact,
    attachmentId: attachment.id,
    stateSessionId: attachment.target.kind === "session" ? attachment.target.sessionId : undefined,
    viewSession: session,
    linked,
  };
  return (
    <section
      className={
        attachment.slot === "tab"
          ? "flex h-full min-h-0 min-w-0 flex-col"
          : "flex min-h-0 min-w-0 flex-col border-b border-border/65"
      }
      aria-label={title}
      data-widget-attachment={attachment.id}
    >
      <div
        className="flex cursor-grab touch-none items-center gap-1 px-2 py-1 [app-region:no-drag]"
        onPointerDown={(event) => {
          const target = event.target;
          if (
            target instanceof Element &&
            !pending &&
            event.currentTarget.contains(target) &&
            !target.closest("[data-widget-options]")
          )
            placement?.pointer(event, attachment);
        }}
      >
        {attachment.slot === "tab" && (
          <WidgetPaneTitle
            attachment={attachment}
            title={title}
            lineageId={attachment.lineageId}
            actions={
              source &&
              !attachment.hidden &&
              !loadError && (
                <WidgetPaneActions source={source} onFullscreen={() => setFullscreen(true)} />
              )
            }
          />
        )}
        <Button
          variant="ghost"
          className={cn(
            "h-auto min-w-0 cursor-grab touch-none justify-start truncate p-0 text-left [app-region:no-drag]",
            attachment.slot === "tab" ? "size-6 shrink-0 justify-center" : "flex-1",
          )}
          data-tooltip={`${title} — drag to move, or press Enter for keyboard placement`}
          aria-label={`Move ${title}`}
          aria-description="Drag to a chat edge or Workspace. Press Enter for keyboard placement."
          disabled={pending}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            placement?.keyboard(attachment);
          }}
        >
          {attachment.slot === "tab" ? <GripIcon /> : <span className="truncate">{title}</span>}
        </Button>
        <div data-widget-options className="flex shrink-0 cursor-default">
          <Popover>
            <PopoverIconTrigger tooltip={`Widget options for ${title}`} disabled={pending}>
              <SettingsIcon size={14} />
            </PopoverIconTrigger>
            <PopoverContent
              align="end"
              className="w-52 space-y-2 p-2"
              aria-label={`Options for ${title}`}
            >
              <Button
                size="sm"
                variant="ghost"
                className="w-full justify-start"
                aria-expanded={!attachment.hidden}
                disabled={pending}
                onClick={() => perform(() => store.hide(attachment.id, !attachment.hidden))}
              >
                {attachment.hidden ? "Show" : "Hide"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="w-full justify-start text-destructive hover:bg-destructive/10 hover:text-destructive"
                aria-label={`Close ${title}`}
                disabled={pending}
                onClick={() => perform(() => store.detach(attachment.id))}
              >
                Close
              </Button>
            </PopoverContent>
          </Popover>
        </div>
      </div>
      {error && <Callout variant="error">{error}</Callout>}
      {!attachment.hidden &&
        (loadError ? (
          <Callout variant="error">
            {loadError}
            <Button
              size="sm"
              variant="outline"
              onClick={() => void store.load(attachment.lineageId)}
            >
              Retry
            </Button>
          </Callout>
        ) : source ? (
          attachment.slot === "tab" ? (
            <WidgetPaneView
              source={source}
              fullscreen={fullscreen}
              onFullscreen={() => setFullscreen(true)}
              onExitFullscreen={() => setFullscreen(false)}
            />
          ) : (
            <WidgetArtifact
              artifact={source.artifact}
              inlineWidgets={widgets}
              attachmentId={source.attachmentId}
              stateSessionId={source.stateSessionId}
              viewSession={session}
              surface="chat"
            />
          )
        ) : (
          <LoadingState label={`Loading ${title}`} />
        ))}
    </section>
  );
});
