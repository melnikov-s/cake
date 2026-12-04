import { useCallback, useEffect, useLayoutEffect } from "react";
import { StoreProvider, observer } from "r-state-tree/react";
import type { ScreenCaptureOverlayStore } from "../stores/ScreenCaptureOverlayStore";
import { CaptureCanvas } from "./ui/capture-canvas";
import { CaptureBounds } from "./ui/capture-bounds";
import { CaptureDestinationPicker } from "./capture-destination-picker";
import { CaptureToolbar } from "./ui/capture-toolbar";
import { AnnotationDraftPopover } from "./annotation-draft-popover";
import { AnnotationItemPopover } from "./annotation-item-popover";
import { Callout } from "./ui/callout";
import { Button } from "./ui/button";
import { applyDocumentTheme } from "../lib/resolved-color-theme";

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
        store.beginCapturePreview();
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
  const labelAnchor =
    snapshot && labelPoint
      ? {
          left: (labelPoint.x / snapshot.width) * window.innerWidth,
          right: (labelPoint.x / snapshot.width) * window.innerWidth,
          top: (labelPoint.y / snapshot.height) * window.innerHeight,
          bottom: (labelPoint.y / snapshot.height) * window.innerHeight,
        }
      : undefined;
  return (
    <div
      className="relative h-screen w-screen overflow-hidden bg-background text-foreground"
      aria-label="Screen capture"
    >
      {snapshot && (
        <CaptureCanvas
          image={snapshot.image}
          drawings={store.numberedDrawings}
          pending={store.pendingDrawing}
          selection={store.capturePreview ? undefined : store.selection}
          mode={store.mode}
          disabled={store.busy || store.cancelled || Boolean(store.capturePreview)}
          onEdit={(index) => store.editLabel(index)}
          onBegin={(point) => store.begin(point)}
          onMove={(point) => store.move(point)}
          onEnd={(point) => store.end(point)}
          onAbandon={() => store.abandonDrag()}
          color={store.annotationColor}
          onError={(error) => {
            store.error = error instanceof Error ? error.message : String(error);
          }}
        />
      )}
      {snapshot && store.capturePreview && (
        <CaptureBounds
          rect={store.capturePreview}
          width={snapshot.width}
          height={snapshot.height}
          topInset={snapshot.automaticTopInset ?? 0}
          onChange={(rect) => store.updateCapturePreview(rect)}
        />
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
          busy={store.busy || !snapshot}
          canCancel={!store.submitting && !store.cancelled}
          canUndo={store.drawings.length > 0}
          copied={store.copied}
          onCopy={() => void store.capture(undefined, true)}
          onMode={(mode) => store.setMode(mode)}
          onUndo={() => store.undo()}
          onCapture={() => void store.capture()}
          onCancel={() => void store.cancel()}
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
