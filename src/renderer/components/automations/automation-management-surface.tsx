import { AutomationNotes } from "./automation-notes";
import { useRef } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../../stores/RootStore";
import { useFormRecording } from "../form-recording";
import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { ArrowLeftIcon, ReloadIcon } from "../ui/icons";
import { SegmentedControlButton, SegmentedControlGroup } from "../ui/segmented-control";
import { Callout } from "../ui/callout";
import { LoadingState } from "../ui/loading-state";
import { DialogBackdrop, DialogContent, DialogTitle, DialogFooter } from "../ui/dialog";
import { AutomationOverview } from "./automation-overview";
import { AutomationDefinition } from "./automation-definition";
import { AutomationRuns } from "./automation-runs";
import { AutomationStateStatus } from "./automation-status";

export const AutomationManagementSurface = observer(function AutomationManagementSurface() {
  const root = useStore(RootStore);
  const archiveButton = useRef<HTMLButtonElement>(null);
  const recording = useFormRecording();
  const dismissArchive = () => {
    root.automationsStore.dismissArchiveConfirmation();
    archiveButton.current?.focus();
  };
  const hub = root.automationsStore;
  const editor = hub.editor;
  const id = hub.selectedId;
  const webhook = editor.automation?.definition.trigger._tag === "Webhook";
  const state =
    hub.catalog.automations.find((item) => item.id === id)?.state ?? editor.automation?.state;
  const back = (
    <IconButton
      tooltip="All automations"
      className="-ml-1.5"
      onClick={() => recording.leave(() => hub.showOverview())}
    >
      <ArrowLeftIcon />
    </IconButton>
  );
  const refreshRuns = (
    <IconButton
      tooltip="Refresh"
      className="ml-auto"
      disabled={hub.history.loading}
      onClick={() => void hub.history.load()}
    >
      <ReloadIcon />
    </IconButton>
  );
  const error =
    hub.error ??
    hub.waiting.error ??
    editor.error ??
    hub.catalog.observationError ??
    root.automationSessionsStore.sessions.find((session) => session.error)?.error;
  return (
    <div className="flex h-full min-h-0 flex-col" data-slot="automation-management">
      {error && (
        <Callout variant="error" role="alert" className="mx-8 mt-4">
          {error}
        </Callout>
      )}
      {hub.globalHistory ? (
        <>
          <header className="flex shrink-0 items-center gap-2 border-b border-border/65 px-8 py-3">
            {back}
            <h1 className="font-display text-base font-semibold tracking-tight">
              Automation history
            </h1>
            {refreshRuns}
          </header>
          <AutomationRuns />
        </>
      ) : !id && !editor.creating ? (
        <AutomationOverview />
      ) : (
        <>
          <header className="grid shrink-0 gap-3 border-b border-border/65 px-8 py-3">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className="flex min-w-0 items-center gap-2">
                {back}
                <h1 className="min-w-0 font-display text-base font-semibold tracking-tight [overflow-wrap:anywhere]">
                  {editor.creating ? "New automation" : (editor.definition?.name ?? "Automation")}
                </h1>
                {state && !editor.creating && (
                  <span className="ml-2 text-xs">
                    <AutomationStateStatus state={state} />
                  </span>
                )}
              </div>
              {id && (
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {state?._tag !== "archived" && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={hub.changing}
                      ref={archiveButton}
                      onClick={() => void hub.requestArchive(id)}
                    >
                      Archive
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={hub.changing}
                    onClick={() =>
                      void (state?._tag === "active" ? hub.pause(id) : hub.activate(id))
                    }
                  >
                    {state?._tag === "archived"
                      ? "Restore"
                      : state?._tag === "active"
                        ? webhook
                          ? "Pause webhook"
                          : "Pause"
                        : webhook
                          ? "Enable webhook"
                          : state?._tag === "suspended"
                            ? "Retry activation"
                            : "Resume"}
                  </Button>
                  {state?._tag !== "archived" && state?._tag !== "suspended" && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={hub.changing}
                      onClick={() => void hub.runNow(id)}
                    >
                      Run now
                    </Button>
                  )}
                </div>
              )}
            </div>
            {state?._tag === "suspended" && <Callout variant="warning">{state.reason}</Callout>}
            {hub.lastTrigger && (
              <p className="text-xs" role="status">
                {hub.lastTrigger._tag === "queued"
                  ? "Run queued"
                  : hub.lastTrigger._tag === "started"
                    ? "Run started"
                    : `Run ${hub.lastTrigger._tag}: ${hub.lastTrigger.reason}`}
              </p>
            )}
            {!editor.creating && (
              <nav className="flex items-center" aria-label="Automation panes">
                <SegmentedControlGroup size="sm">
                  {(["definition", "runs", "notes"] as const).map((tab) => (
                    <SegmentedControlButton
                      key={tab}
                      size="sm"
                      active={hub.tab === tab}
                      onClick={() => recording.submit(() => void hub.showTab(tab))}
                    >
                      {tab[0]!.toUpperCase() + tab.slice(1)}
                    </SegmentedControlButton>
                  ))}
                </SegmentedControlGroup>
                {hub.tab === "runs" && refreshRuns}
                {hub.tab === "notes" && !hub.notes.selected && (
                  <IconButton
                    tooltip="Refresh notes"
                    className="ml-auto"
                    disabled={hub.notes.loading}
                    onClick={() => void hub.notes.load()}
                  >
                    <ReloadIcon />
                  </IconButton>
                )}
              </nav>
            )}
          </header>
          {editor.loading ? (
            <div className="p-8">
              <LoadingState label="Loading automation" />
            </div>
          ) : hub.tab === "definition" || editor.creating ? (
            <AutomationDefinition recording={recording} />
          ) : hub.tab === "notes" ? (
            <AutomationNotes store={hub.notes} />
          ) : (
            <AutomationRuns />
          )}
        </>
      )}
      {recording.confirmation}
      {hub.archiveConfirmationId && (
        <DialogBackdrop
          aria-label="Archive automation"
          onClose={dismissArchive}
          onKeyDown={(event) => {
            if (event.key === "Escape") dismissArchive();
          }}
        >
          <DialogContent>
            <DialogTitle>Archive automation</DialogTitle>
            <p className="mt-4 text-sm">
              Let running sessions finish, or stop them? Queued runs will be canceled.
            </p>
            <DialogFooter>
              <Button variant="ghost" autoFocus onClick={dismissArchive}>
                Cancel
              </Button>
              <Button
                variant="outline"
                disabled={hub.changing}
                onClick={() => {
                  if (hub.archiveConfirmationId)
                    void hub.archive(hub.archiveConfirmationId, "let-finish");
                }}
              >
                Let finish
              </Button>
              <Button
                variant="destructive"
                disabled={hub.changing}
                onClick={() => {
                  if (hub.archiveConfirmationId)
                    void hub.archive(hub.archiveConfirmationId, "stop");
                }}
              >
                Stop and archive
              </Button>
            </DialogFooter>
          </DialogContent>
        </DialogBackdrop>
      )}
    </div>
  );
});
