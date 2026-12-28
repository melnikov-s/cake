import { Schema } from "effect";
import {
  EPHEMERAL_INSTRUCTION_MAX,
  EphemeralInstruction,
  type EphemeralInstruction as Item,
} from "./ephemeral-instructions";

const { id, kind, name, text, addedBy } = EphemeralInstruction.fields;
const timestamp = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.makeFilter((value: string) => Number.isFinite(Date.parse(value)), {
    expected: "an ISO timestamp",
  }),
);

export const EphemeralInstructionAdd = Schema.Struct({
  text: Schema.Trim.pipe(
    Schema.check(Schema.isMinLength(1), Schema.isMaxLength(EPHEMERAL_INSTRUCTION_MAX)),
  ),
  endsAt: Schema.optionalKey(
    timestamp.annotate({ description: "When it ends by itself, as an ISO timestamp." }),
  ),
});
export const EphemeralInstructionSetEnd = Schema.Struct({
  id,
  endsAt: Schema.NullOr(timestamp).annotate({
    description: "An ISO timestamp in the future, or null for no end time.",
  }),
});
export const EphemeralInstructionRemove = Schema.Struct({ id });
export const EphemeralInstructionListed = Schema.Struct({
  active: Schema.Array(
    Schema.Struct({
      id,
      kind,
      name,
      text,
      addedBy,
      addedAt: Schema.String,
      endsAt: Schema.optionalKey(Schema.String),
    }),
  ),
});
export const EphemeralInstructionChanged = Schema.Struct({
  id,
  status: Schema.Literals(["active", "removed"]),
  endsAt: Schema.optionalKey(Schema.String),
});

/** The skills and temporary instructions of one chat, for its agent. Times are in milliseconds. */
export interface EphemeralInstructionControl {
  list(signal: AbortSignal): Promise<readonly Item[]>;
  add(
    input: { readonly text: string; readonly endsAt: number | undefined },
    signal: AbortSignal,
  ): Promise<string>;
  setEnd(
    input: { readonly id: string; readonly endsAt: number | undefined },
    signal: AbortSignal,
  ): Promise<void>;
  remove(id: string, signal: AbortSignal): Promise<void>;
}
