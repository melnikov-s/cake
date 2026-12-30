import type { ReactNode } from "react";
import type { CaptureMode } from "../../../contracts/desktop/screen-capture-data";
import type { CaptureAnnotationColor } from "../../../utils/capture-annotation-colors";
import { AnnotationColorPicker } from "./annotation-color-picker";
import { FloatingToolbar } from "./floating-toolbar";
import { Button } from "./button";
import { IconButton } from "./icon-button";
import {
  CaptureArrowIcon,
  CaptureDisplayIcon,
  CloseIcon,
  CopyIcon,
  CheckIcon,
  EditIcon,
  MicrophoneIcon,
  CropIcon,
  NoteIcon,
  UndoIcon,
} from "./icons";

/** Compact movable capture controls, outside the exported canvas. */
export function CaptureToolbar({
  destination,
  canAttach = true,
  mode,
  color,
  onColor,
  autoOpenNote,
  onToggleAutoOpenNote,
  busy,
  canCancel,
  canUndo,
  copied,
  onCopy,
  onMode,
  onUndo,
  onCapture,
  onCancel,
  recording,
  paused,
  reviewing = false,
  onRecord,
}: {
  destination?: ReactNode;
  canAttach?: boolean;
  mode: CaptureMode;
  color: CaptureAnnotationColor;
  onColor(color: CaptureAnnotationColor): void;
  autoOpenNote: boolean;
  onToggleAutoOpenNote(): void;
  busy: boolean;
  canCancel: boolean;
  canUndo: boolean;
  copied: boolean;
  onCopy(): void;
  onMode(mode: CaptureMode): void;
  onUndo(): void;
  onCapture(): void;
  onCancel(): void;
  /** While the user talks and draws, these controls take the place of everything about sending. */
  recording?: ReactNode;
  paused: boolean;
  /** The panel with the spoken words has its own controls to record and attach. */
  reviewing?: boolean;
  onRecord(): void;
}) {
  const talking = recording !== undefined;
  const drawingDisabled = busy || paused;
  return (
    <FloatingToolbar
      role="toolbar"
      aria-label="Screen capture tools"
      aria-busy={busy}
      // The native overlay covers the full display, including the MacBook notch/menu bar.
      // Lower only the initial strip by 40 CSS pixels; dragged geometry stays with the primitive.
      className="top-14"
    >
      {destination}
      {talking ? (
        recording
      ) : (
        <>
          {!reviewing && (
            <div className="mr-1 border-r border-border pr-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={onRecord}>
                <MicrophoneIcon />
                Talk &amp; Draw
              </Button>
            </div>
          )}
          <IconButton
            tooltip="Crop: drag to attach"
            ariaLabel="Crop"
            aria-pressed={mode === "crop"}
            disabled={busy}
            onClick={() => onMode("crop")}
          >
            <CropIcon />
          </IconButton>
        </>
      )}
      <IconButton
        tooltip="Annotate: draw an arrow"
        ariaLabel="Annotate"
        aria-pressed={mode === "annotate"}
        disabled={drawingDisabled}
        onClick={() => onMode("annotate")}
      >
        <CaptureArrowIcon />
      </IconButton>
      <IconButton
        tooltip="Freehand"
        ariaLabel="Freehand"
        aria-pressed={mode === "freehand"}
        disabled={drawingDisabled}
        onClick={() => onMode("freehand")}
      >
        <EditIcon />
      </IconButton>
      {!talking && (
        <IconButton
          tooltip="Open note after drawing"
          ariaLabel="Open note after drawing"
          aria-pressed={autoOpenNote}
          disabled={busy}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.stopPropagation();
          }}
          onClick={(event) => {
            // Pointer activation should leave Enter available for capture. Keep keyboard focus.
            if (event.detail > 0) event.currentTarget.blur();
            onToggleAutoOpenNote();
          }}
        >
          <NoteIcon />
        </IconButton>
      )}
      <AnnotationColorPicker value={color} onChange={onColor} disabled={drawingDisabled} />
      <IconButton tooltip="Undo drawing" disabled={drawingDisabled || !canUndo} onClick={onUndo}>
        <UndoIcon />
      </IconButton>
      {!talking && (
        <>
          <IconButton
            iconSize="inline"
            tooltip={copied ? "Copied image and text" : "Copy image and text"}
            ariaLabel="Copy image and text"
            disabled={busy}
            onClick={onCopy}
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
          </IconButton>
          {!reviewing && (
            <IconButton
              iconSize="inline"
              tooltip={busy ? "Attaching screenshot…" : "Attach full display (Enter)"}
              ariaLabel="Attach full display"
              disabled={busy || !canAttach}
              onClick={onCapture}
            >
              <CaptureDisplayIcon />
            </IconButton>
          )}
          <IconButton
            tooltip="Cancel (Escape)"
            ariaLabel="Cancel"
            disabled={!canCancel}
            onClick={onCancel}
          >
            <CloseIcon />
          </IconButton>
        </>
      )}
    </FloatingToolbar>
  );
}
