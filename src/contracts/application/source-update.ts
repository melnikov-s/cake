import { Schema } from "effect";

const SourceUpdateStep = Schema.Literals(["dependencies", "build", "restart"]);
export type SourceUpdateStep = typeof SourceUpdateStep.Type;

const SourceUpdateFailure = Schema.Struct({ message: Schema.String, details: Schema.String });
export interface SourceUpdateFailure extends Schema.Schema.Type<typeof SourceUpdateFailure> {}

const SourceUpdateStatus = Schema.Union([
  /** Nothing is newer, or this Cake does not run from a source checkout. */
  Schema.Struct({ status: Schema.Literal("none") }),
  Schema.Struct({ status: Schema.Literal("available"), commits: Schema.Int }),
  Schema.Struct({
    status: Schema.Literal("updating"),
    step: SourceUpdateStep,
    startedAt: Schema.Number,
  }),
  Schema.Struct({ status: Schema.Literal("failed"), ...SourceUpdateFailure.fields }),
]);
export type SourceUpdateStatus = typeof SourceUpdateStatus.Type;
export const sameSourceUpdateStatus = Schema.toEquivalence(SourceUpdateStatus);

/** What a restart interrupts. */
const InterruptedWork = Schema.Struct({
  sessions: Schema.Int,
  backgroundCommands: Schema.Int,
});
export interface InterruptedWork extends Schema.Schema.Type<typeof InterruptedWork> {}

export const SourceUpdate = Schema.Struct({ update: SourceUpdateStatus, work: InterruptedWork });
export interface SourceUpdate extends Schema.Schema.Type<typeof SourceUpdate> {}

export const noSourceUpdate: SourceUpdate = {
  update: { status: "none" },
  work: { sessions: 0, backgroundCommands: 0 },
};

/** The facts behind the status. A failure stays until the user tries again. */
export function sourceUpdateStatus(facts: {
  readonly commits: number;
  readonly progress?: { readonly step: SourceUpdateStep; readonly startedAt: number } | undefined;
  readonly failure?: SourceUpdateFailure | undefined;
}): SourceUpdateStatus {
  if (facts.progress) return { status: "updating", ...facts.progress };
  if (facts.commits === 0) return { status: "none" };
  if (facts.failure) return { status: "failed", ...facts.failure };
  return { status: "available", commits: facts.commits };
}
