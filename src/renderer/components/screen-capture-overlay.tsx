import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { StoreProvider, observer } from "r-state-tree/react";
import type { ScreenCaptureOverlayStore } from "../stores/ScreenCaptureOverlayStore";
import { CaptureCanvas } from "./ui/capture-canvas";
import { CaptureStage } from "./ui/capture-stage";
import { CaptureBounds } from "./ui/capture-bounds";
import { CaptureDestinationPicker } from "./capture-destination-picker";
import { CaptureToolbar } from "./ui/capture-toolbar";
import { CaptureReview } from "./capture-review";
import { VoiceMeter } from "./ui/voice-meter";
import { captureTime } from "../../contracts/desktop/capture-text";
import { AnnotationDraftPopover } from "./annotation-draft-popover";
import { AnnotationItemPopover } from "./annotation-item-popover";
import { Callout } from "./ui/callout";
import { Button } from "./ui/button";
import { PauseIcon, PlayIcon, StopIcon } from "./ui/icons";
import { LoadingSpinner } from "./ui/loading-state";
import { cn } from "../lib/utils";
import { applyDocumentTheme } from "../lib/resolved-color-theme";

const RecordingControls = observer(function RecordingControls({
  store,
  canAttach,
}: {
  store: ScreenCaptureOverlayStore;
  canAttach: boolean;
}) {
  const { recording } = store;
  const attaching = !recording.active;
  const { paused } = recording;
  return (
    <>
      <span
        className={cn(
          "flex items-center gap-2 pr-2 pl-1 text-xs font-medium tabular-nums",
          paused ? "text-attention-ink" : "text-destructive",
        )}
      >
        <span role="status" className={paused ? undefined : "sr-only"}>
          {paused
            ? "Paused"
            : attaching
              ? "Attaching"
              : recording.phase === "starting"
                ? "Starting the microphone"
                : "Recording"}
        </span>
        {!paused &&
          (attaching || recording.phase === "starting" ? (
            <LoadingSpinner />
          ) : (
            <VoiceMeter level={recording.level} size="sm" />
          ))}
        {captureTime(recording.elapsedMs)}
      </span>
      <Button
        size="sm"
        variant={paused ? "default" : "outline"}
        disabled={attaching}
        onClick={() => (paused ? void recording.resume() : store.pauseRecording())}
      >
        {paused ? <PlayIcon /> : <PauseIcon />}
        {paused ? "Resume" : "Pause"}
      </Button>
      <Button
        size="sm"
        variant={paused ? "outline" : "default"}
        disabled={attaching}
        onClick={() => void store.stopRecording()}
      >
        <StopIcon />
        Stop
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={!canAttach || attaching}
        onClick={() => void store.capture(undefined, false, true)}
      >
        Attach &amp; next
      </Button>
    </>
  );
});

export const ScreenCaptureOverlay = observer(function ScreenCaptureOverlay({
  store,
}: {
  store: ScreenCaptureOverlayStore;
}) {
  const closeLabel = useCallback(() => store.commitLabel(), [store]);
  const cancelLabel = useCallback(() => store.cancelLabel(), [store]);
  const deleteLabel = useCallback(() => store.deleteLabel(), [store]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        store.escape();
      } else if (
        event.key === "Enter" &&
        !(
          event.target instanceof HTMLElement &&
          event.target.closest('[contenteditable]:not([contenteditable="false"]), [role="textbox"]')
        ) &&
        !(event.target instanceof HTMLTextAreaElement) &&
        !(event.target instanceof HTMLInputElement) &&
        !(event.target instanceof HTMLSelectElement) &&
        (!(event.target instanceof HTMLButtonElement) || event.target.hasAttribute("aria-pressed"))
      ) {
        event.preventDefault();
        if (store.recording.active) void store.stopRecording();
        else store.beginCapturePreview();
      }
    };
    const keyup = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !store.capturePreview) return;
      event.preventDefault();
      void store.releaseCapturePreview();
    };
    const blur = () => store.cancelCapturePreview();
    window.addEventListener("keydown", keydown);
    window.addEventListener("keyup", keyup);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("blur", blur);
    };
  }, [store]);
  const snapshot = store.snapshot;
  const labelPoint = store.labelPoint;
  const batch = snapshot?.routing.batch;
  const canAttach = Boolean(store.destinationPicker?.destination);
  const theme = snapshot?.routing.appearance.theme;
  const importedTheme = snapshot?.routing.appearance.importedTheme;
  useLayoutEffect(() => {
    if (!theme) return;
    applyDocumentTheme(theme, importedTheme);
    return () => applyDocumentTheme("system");
  }, [theme, importedTheme]);
  const stage = useRef<HTMLDivElement>(null);
  const stageBox = labelPoint && stage.current?.getBoundingClientRect();
  const labelAnchor =
    snapshot && labelPoint && stageBox
      ? {
          left: stageBox.left + (labelPoint.x / snapshot.width) * stageBox.width,
          right: stageBox.left + (labelPoint.x / snapshot.width) * stageBox.width,
          top: stageBox.top + (labelPoint.y / snapshot.height) * stageBox.height,
          bottom: stageBox.top + (labelPoint.y / snapshot.height) * stageBox.height,
        }
      : undefined;
  return (
    <div
      className="relative h-screen w-screen overflow-hidden bg-background text-foreground"
      aria-label="Screen capture"
    >
      {snapshot && (
        <div
          className={cn(
            "grid h-full",
            store.reviewing && "grid-cols-[minmax(0,1fr)_clamp(18rem,26vw,28rem)]",
          )}
        >
          <CaptureStage width={snapshot.width} height={snapshot.height} stageRef={stage}>
            <CaptureCanvas
              image={snapshot.image}
              drawings={store.numberedDrawings}
              pending={store.pendingDrawing}
              selection={store.capturePreview ? undefined : store.selection}
              selectedMark={store.selectedMark}
              mode={store.mode}
              disabled={
                store.busy ||
                store.cancelled ||
                store.finishing ||
                store.recording.paused ||
                Boolean(store.capturePreview)
              }
              onEdit={store.recording.active ? undefined : (index) => store.editLabel(index)}
              onBegin={(point, timestamp) => store.begin(point, timestamp)}
              onMove={(point) => store.move(point)}
              onEnd={(point, timestamp) => store.end(point, timestamp)}
              onAbandon={() => store.abandonDrag()}
              color={store.annotationColor}
              onError={(error) => {
                store.error = error instanceof Error ? error.message : String(error);
              }}
            />
            {store.capturePreview && (
              <CaptureBounds
                rect={store.capturePreview}
                width={snapshot.width}
                height={snapshot.height}
                topInset={snapshot.automaticTopInset ?? 0}
                onChange={(rect) => store.updateCapturePreview(rect)}
              />
            )}
          </CaptureStage>
          {store.reviewing && <CaptureReview store={store} canAttach={canAttach} />}
        </div>
      )}
      {labelAnchor && (
        <StoreProvider store={store.dictationStore}>
          {store.editingDraft ? (
            <AnnotationDraftPopover
              key={store.editingIndex}
              anchor={labelAnchor}
              draft={{
                value: store.label,
                onChange: (value) => {
                  store.label = value;
                },
              }}
              onSave={closeLabel}
              onClose={closeLabel}
              onCancel={cancelLabel}
            />
          ) : (
            <AnnotationItemPopover
              key={store.editingIndex}
              anchor={labelAnchor}
              annotation={{
                comment: store.label,
                selectedText: `Annotation ${store.numberAt(store.editingIndex!)}`,
              }}
              onSave={(comment) => {
                store.label = comment;
                store.commitLabel();
              }}
              onClose={cancelLabel}
              onRemove={deleteLabel}
            />
          )}
        </StoreProvider>
      )}
      {!snapshot && (
        <div className="absolute inset-0 flex items-center justify-center p-4">
          <div className="flex max-w-lg flex-col gap-3">
            {store.error ? (
              <Callout variant="error" role="alert">
                <p className="font-medium">Screen capture could not initialize</p>
                Cancel and try capturing again, or restart Cake if this continues.
                <div className="mt-2 break-words text-xs">{store.error}</div>
              </Callout>
            ) : (
              <p role="status">Loading screen capture…</p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => void store.cancel()}>
                Cancel
              </Button>
              {store.error && (
                <Button
                  disabled={store.initializing || store.cancelled}
                  onClick={() => void store.initialize()}
                >
                  Retry
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
      {snapshot && !store.capturePreview && (
        <CaptureToolbar
          destination={
            store.destinationPicker && (
              <StoreProvider store={store.destinationPicker}>
                <CaptureDestinationPicker
                  disabled={store.busy || store.cancelled}
                  lockedLabel={batch?.label}
                  captureActions={
                    <div className="mb-1 flex flex-col border-b border-border pb-1">
                      <Button
                        variant="ghost"
                        className="justify-start"
                        disabled={!canAttach || store.busy}
                        onClick={() => void store.capture(undefined, false, true)}
                      >
                        Attach &amp; next
                      </Button>
                      <Button
                        variant="ghost"
                        className="justify-start"
                        disabled={!canAttach || store.busy}
                        onClick={() => void store.capture()}
                      >
                        Attach &amp; finish
                      </Button>
                      {batch && (
                        <Button
                          variant="ghost"
                          className="justify-start"
                          disabled={store.busy}
                          onClick={() => void store.cancel(true)}
                        >
                          End batch without attaching
                        </Button>
                      )}
                    </div>
                  }
                />
              </StoreProvider>
            )
          }
          canAttach={canAttach}
          autoOpenNote={store.autoOpenNote}
          onToggleAutoOpenNote={() => store.toggleAutoOpenNote()}
          mode={store.mode}
          color={store.annotationColor}
          onColor={(color) => store.selectColor(color)}
          busy={store.busy || store.finishing || !snapshot}
          canCancel={!store.submitting && !store.cancelled}
          canUndo={store.drawings.length > 0}
          copied={store.copied}
          onCopy={() => void store.capture(undefined, true)}
          onMode={(mode) => store.setMode(mode)}
          onUndo={() => store.undo()}
          onCapture={() => void store.capture()}
          onCancel={() => store.requestCancel()}
          onRecord={() => store.startRecording()}
          paused={store.recording.paused}
          reviewing={store.reviewing}
          recording={
            store.recording.used && !store.reviewing ? (
              <RecordingControls store={store} canAttach={canAttach} />
            ) : undefined
          }
        />
      )}
      {store.awaitingMuteState && (
        <div className="absolute bottom-4 left-1/2 z-20 max-w-[calc(100vw-32px)] -translate-x-1/2">
          <Callout>
            Dictation mute state is unavailable from an older Cake build. Dictation stays paused
            until synchronized or you unmute it.
          </Callout>
        </div>
      )}
      {snapshot && !store.reviewing && store.recording.error && (
        <div className="absolute bottom-4 left-1/2 z-20 max-w-[calc(100vw-32px)] -translate-x-1/2">
          <Callout variant="error" role="alert">
            {store.recording.error}
          </Callout>
        </div>
      )}
      {snapshot && store.error && (
        <div className="absolute bottom-4 left-1/2 z-20 max-w-[calc(100vw-32px)] -translate-x-1/2">
          <Callout variant="error" role="alert">
            {store.error}
          </Callout>
        </div>
      )}
    </div>
  );
});
