import { Schema } from "effect";
import { DictationDiscardFilters } from "../dictation/discard-filters";
import {
  DictationVoiceIds,
  SpeechRecognitionSettings,
  TextProcessingMode,
} from "../dictation/dictation-data";
import { ProjectIcon, SessionLabel } from "../application/application-data";
import { IntegrationIdentity } from "../integrations/icons";
import { WorktreeRecord, WorktreeCatalogEntry } from "../worktrees/managed-worktree-data";
import { ImportedColorTheme } from "../themes/color-theme";

import { CAPTURE_ANNOTATION_COLORS } from "../../utils/capture-annotation-colors";

export const CaptureAnnotationColor = Schema.Literals(CAPTURE_ANNOTATION_COLORS);
export type CaptureAnnotationColor = Schema.Schema.Type<typeof CaptureAnnotationColor>;

export const DEFAULT_CAPTURE_SHORTCUT = "Mod+Shift+8";
export const DEFAULT_TALK_AND_DRAW_SHORTCUT = "Mod+Shift+9";
export const DEFAULT_CAPTURE_MAX_DIMENSION = 2048;

export const ScreenCaptureSettings = Schema.Struct({
  shortcut: Schema.String.check(Schema.isMaxLength(128)),
  talkAndDrawShortcut: Schema.String.check(Schema.isMaxLength(128)),
  autoPlaceTalkAndDraw: Schema.Boolean,
  maxDimension: Schema.Int.check(Schema.isBetween({ minimum: 256, maximum: 8192 })),
});
export interface ScreenCaptureSettings extends Schema.Schema.Type<typeof ScreenCaptureSettings> {}

export const CaptureDestination = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("project-session"), sessionId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("cake-chat"), sessionId: Schema.String }),
]);
export type CaptureDestination = Schema.Schema.Type<typeof CaptureDestination>;

/** Frozen sidebar presentation facts; the overlay does not create another session catalog. */
export const CaptureSessionOption = Schema.Struct({
  sessionId: Schema.String,
  title: Schema.String,
  modifiedAt: Schema.String,
  activityTime: Schema.String,
  labels: Schema.Array(SessionLabel),
  activity: Schema.optionalKey(
    Schema.Literals(["waiting", "running", "background", "queued", "blocked", "unread", "stopped"]),
  ),
  worktreeName: Schema.optionalKey(Schema.String),
  /** A key of `integrations`, when the session does not run on Pi. */
  integration: Schema.optionalKey(Schema.String),
  familyParentSessionId: Schema.optionalKey(Schema.String),
  familyChildSessionIds: Schema.optionalKey(Schema.Array(Schema.String)),
  familyDepth: Schema.optionalKey(Schema.Int),
  managedWorktree: Schema.optionalKey(
    Schema.Struct({
      branch: WorktreeRecord.fields.branch,
      baseBranch: WorktreeRecord.fields.baseBranch,
      defaultBranch: WorktreeCatalogEntry.fields.defaultBranch,
      parentWorktreePath: WorktreeRecord.fields.parentWorktreePath,
      state: WorktreeRecord.fields.state,
    }),
  ),
});
export interface CaptureSessionOption extends Schema.Schema.Type<typeof CaptureSessionOption> {}
export const CapturePreferences = Schema.Struct({
  /** Only the dedicated shortcut requests a new recording. Never persist this intent. */
  talkAndDraw: Schema.optionalKey(Schema.Literal(true)),
  annotationColor: CaptureAnnotationColor,
  projects: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      name: Schema.String,
      icon: Schema.optionalKey(ProjectIcon),
      sessions: Schema.Array(CaptureSessionOption),
      chatSessionId: Schema.optionalKey(Schema.String),
    }),
  ),
  cakeChats: Schema.Array(CaptureSessionOption),
  /** Listed once each, because an icon can be a large image. */
  integrations: Schema.optionalKey(Schema.Record(Schema.String, IntegrationIdentity)),
  appearance: Schema.Struct({
    theme: Schema.Literals(["system", "light", "dark"]),
    importedTheme: Schema.optional(ImportedColorTheme),
    projectAvatarsEnabled: Schema.Boolean,
    sessionAvatarsEnabled: Schema.Boolean,
    sidebarCharactersEnabled: Schema.Boolean,
  }),
  dictation: Schema.Struct({
    enabled: Schema.Boolean,
    // Older main builds strip this key while relaying routing. Absence means unknown,
    // not unmuted; the overlay must wait for shared mute state or explicit user intent.
    muted: Schema.optionalKey(Schema.Boolean),
    deviceId: Schema.String,
    textProcessingMode: TextProcessingMode,
    recognition: SpeechRecognitionSettings,
    voiceIds: Schema.optionalKey(Schema.NullOr(DictationVoiceIds)),
    discardFilters: Schema.optionalKey(DictationDiscardFilters),
  }),
  defaultDestination: Schema.optionalKey(CaptureDestination),
  autoOpenNote: Schema.optionalKey(Schema.Boolean),
  /** The next free mark number of each destination whose draft already holds marks. */
  nextMarks: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Int.check(Schema.isGreaterThan(0))),
  ),
  batch: Schema.optionalKey(
    Schema.Struct({
      destination: CaptureDestination,
      label: Schema.String,
      /** The last screenshot was recorded, so this one goes on recording. */
      recording: Schema.Boolean,
    }),
  ),
});
export interface CapturePreferences extends Schema.Schema.Type<typeof CapturePreferences> {}

export function startsCaptureRecording(routing: CapturePreferences) {
  return routing.talkAndDraw || routing.batch?.recording;
}

export const CaptureImage = Schema.String.check(Schema.isMaxLength(48_000_000));
const CaptureData = Schema.String.check(Schema.isMaxLength(20_000_000));
const captureDetails = {
  annotationText: Schema.String,
  destination: CaptureDestination,
  /** The highest mark number in the image. Absent without marks. */
  lastMark: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  /** Present for Attach & next: how the next screenshot opens. */
  next: Schema.optionalKey(Schema.Literals(["notes", "recording"])),
};
const markNumbers = Schema.Array(Schema.Int);
export const CaptureSubmission = Schema.Struct({
  ...captureDetails,
  image: CaptureImage,
  /** Sheets with an enlarged part of the screenshot around each of these marks. */
  closeUps: Schema.optionalKey(
    Schema.Array(Schema.Struct({ marks: markNumbers, image: CaptureImage })),
  ),
});
export interface CaptureSubmission extends Schema.Schema.Type<typeof CaptureSubmission> {}

export const CaptureResult = Schema.Struct({
  ...captureDetails,
  data: CaptureData,
  closeUps: Schema.optionalKey(
    Schema.Array(Schema.Struct({ marks: markNumbers, data: CaptureData })),
  ),
});
export interface CaptureResult extends Schema.Schema.Type<typeof CaptureResult> {}

export const CaptureAttachmentRequest = Schema.Struct({
  requestId: Schema.String.check(Schema.isUUID()),
  result: CaptureResult,
});
export interface CaptureAttachmentRequest extends Schema.Schema.Type<
  typeof CaptureAttachmentRequest
> {}

/** Preferences return even when the overlay is cancelled, for the owner's window snapshot. */
export const CaptureCompletion = Schema.Struct({
  annotationColor: CaptureAnnotationColor,
  autoOpenNote: Schema.optionalKey(Schema.Boolean),
  endBatch: Schema.optionalKey(Schema.Boolean),
});
export interface CaptureCompletion extends Schema.Schema.Type<typeof CaptureCompletion> {}
export const ScreenCaptureSnapshot = Schema.Struct({
  image: CaptureImage,
  routing: CapturePreferences,
  /** Screenshot-pixel menu-bar boundary; null means automatic geometry is unavailable. */
  automaticTopInset: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  width: Schema.Int.check(Schema.isGreaterThan(0)),
  height: Schema.Int.check(Schema.isGreaterThan(0)),
  maxDimension: ScreenCaptureSettings.fields.maxDimension,
});
export interface ScreenCaptureSnapshot extends Schema.Schema.Type<typeof ScreenCaptureSnapshot> {}

/** Electron accelerators use logical keys rather than DOM key names. */
export function captureAccelerator(shortcut: string): string {
  return shortcut
    .split("+")
    .map((key) => {
      if (key === "Mod") return "CommandOrControl";
      if (key === "Meta") return "Command";
      if (key === "Ctrl") return "Control";
      if (key.startsWith("Arrow")) return key.slice(5);
      if (key === " ") return "Space";
      return key;
    })
    .join("+");
}

export interface CapturePoint {
  readonly x: number;
  readonly y: number;
}
export interface CaptureRect extends CapturePoint {
  readonly width: number;
  readonly height: number;
}
/** Milliseconds since the recording started. */
export interface CaptureInterval {
  readonly start: number;
  readonly end: number;
}
export type CaptureDrawing = {
  readonly number?: number;
  /** When it was drawn. Absent for a drawing with a note of its own. */
  readonly drawn?: CaptureInterval;
  /** Where the user put its mark in the spoken words, if not where it was drawn. */
  readonly spokenAt?: number;
} & (
  | {
      readonly kind: "arrow";
      readonly start: CapturePoint;
      readonly end: CapturePoint;
      readonly label: string;
    }
  | { readonly kind: "freehand"; readonly points: readonly CapturePoint[]; readonly label: string }
);

export type CaptureMode = "crop" | "annotate" | "freehand";

/** Where the number goes. A note opens where the drawing ended. Without one the number stays at
 * the beginning, so that it does not cover the place that a hand-drawn arrow points to. */
export function captureDrawingAnchor(drawing: CaptureDrawing): CapturePoint {
  if (drawing.kind === "arrow") return drawing.start;
  return drawing.points.at(drawing.drawn ? 0 : -1)!;
}

export const captureDrawingPoints = (drawing: CaptureDrawing): readonly CapturePoint[] =>
  drawing.kind === "arrow" ? [drawing.start, drawing.end] : drawing.points;

/** Keep original marker identities when a crop excludes other drawings. */
export function numberedCaptureDrawings(drawings: readonly CaptureDrawing[], rect?: CaptureRect) {
  return drawings
    .map((drawing, index) => ({ drawing, number: drawing.number ?? index + 1 }))
    .filter(({ drawing }) => {
      if (!rect) return true;
      const points = captureDrawingPoints(drawing);
      return points.some((point, index) =>
        captureSegmentIntersectsRect(points[Math.max(0, index - 1)]!, point, rect),
      );
    });
}

/** Clip a line's parameter range against the rectangle's two coordinate intervals. */
function captureSegmentIntersectsRect(start: CapturePoint, end: CapturePoint, rect: CaptureRect) {
  let enter = 0;
  let leave = 1;
  for (const [from, to, min, max] of [
    [start.x, end.x, rect.x, rect.x + rect.width],
    [start.y, end.y, rect.y, rect.y + rect.height],
  ] as const) {
    const delta = to - from;
    if (delta === 0) {
      if (from < min || from > max) return false;
    } else {
      const first = (min - from) / delta;
      const last = (max - from) / delta;
      enter = Math.max(enter, Math.min(first, last));
      leave = Math.min(leave, Math.max(first, last));
      if (enter > leave) return false;
    }
  }
  return true;
}

export function captureAnnotationText(
  drawings: readonly CaptureDrawing[],
  rect?: CaptureRect,
): string {
  return numberedCaptureDrawings(drawings, rect)
    .map(
      ({ drawing, number }) =>
        `${number}. ${drawing.label.trim().replace(/\n/g, `\n${" ".repeat(String(number).length + 2)}`) || "(No text)"}`,
    )
    .join("\n");
}

export function captureRect(start: CapturePoint, end: CapturePoint): CaptureRect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

export function captureOutputSize(width: number, height: number, maxDimension: number) {
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
