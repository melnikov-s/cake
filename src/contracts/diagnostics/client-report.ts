import { Schema } from "effect";
import { SafeError } from "../../utils/safe-error";

const request = Schema.String.check(
  Schema.isMaxLength(80),
  Schema.isPattern(/^[a-zA-Z]+\.[a-zA-Z-]+$/),
);

const itemId = Schema.String.check(Schema.isPattern(/^[\w:.@-]{1,160}$/));
export const isReportableId = Schema.is(itemId);

const pointers = ["pen", "touch", "mouse"] as const;
/** The kind of pointer that began a stroke and the kind that ended it. */
const PointerChange = Schema.Literals(
  pointers.flatMap((from) => pointers.map((to) => `${from}-${to}` as const)),
);

/**
 * What went wrong in a window or browser tab. A remote browser can send anything, so every field
 * has a fixed form and none can carry a sentence.
 */
export const ClientReport = Schema.Struct({
  kind: Schema.Literals([
    "error",
    "rejection",
    "render",
    "startup",
    "request",
    "conversation",
    "widget",
    "stroke",
  ]),
  error: SafeError,
  /** Shared with the backend operations that the same user action started. */
  trace: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/))),
  /** `click new-session-button`: the kind of input and Cake's own name for the control. */
  action: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxLength(80),
      Schema.isPattern(/^(?:click|key|submit)(?: [\w-]+)?$/),
    ),
  ),
  /** The request that failed. */
  request: Schema.optionalKey(request),
  failure: Schema.optionalKey(Schema.Literals(["transport", "rejected", "unexpected"])),
  /** The conversation that could not show something, and the item in it. */
  sessionId: Schema.optionalKey(itemId),
  partId: Schema.optionalKey(itemId),
  /** The widget that stopped, and what it was doing. */
  artifactId: Schema.optionalKey(itemId),
  phase: Schema.optionalKey(Schema.Literals(["opening", "downloading", "starting", "running"])),
  /** How the system interrupted a stroke. Never where it was or what was said. */
  event: Schema.optionalKey(
    Schema.Literals(["pointercancel", "pointermove", "pointerdown", "pointerup"]),
  ),
  reason: Schema.optionalKey(PointerChange),
  idChanged: Schema.optionalKey(Schema.Boolean),
  captureLost: Schema.optionalKey(Schema.Boolean),
  buttons: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 63 }))),
  durationMs: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 60 * 60_000 })),
  ),
  /** The requests the same action had started. */
  started: Schema.optionalKey(Schema.Array(request).check(Schema.isMaxLength(8))),
  /** How long ago it happened. A tab without a connection reports later. */
  agoMs: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 24 * 60 * 60_000 })),
  /** The same thing again since the last report. */
  repeats: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 })),
  ),
});
export interface ClientReport extends Schema.Schema.Type<typeof ClientReport> {}
