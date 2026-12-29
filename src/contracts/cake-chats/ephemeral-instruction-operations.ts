import { Schema } from "effect";
import {
  EPHEMERAL_INSTRUCTION_MAX,
  EphemeralInstruction,
  type EphemeralInstruction as Item,
} from "./ephemeral-instructions";

const { id, kind, name, text, addedBy } = EphemeralInstruction.fields;

export const EphemeralInstructionAdd = Schema.Struct({
  text: Schema.Trim.pipe(
    Schema.check(Schema.isMinLength(1), Schema.isMaxLength(EPHEMERAL_INSTRUCTION_MAX)),
  ),
  untilCompaction: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "true: it does not come back after a compaction." }),
  ),
});
export const EphemeralInstructionSetUntilCompaction = Schema.Struct({
  id,
  untilCompaction: Schema.Boolean.annotate({
    description: "true: keep it until the next compaction. false: it comes back after each one.",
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
      untilCompaction: Schema.Boolean,
    }),
  ),
});
export const EphemeralInstructionChanged = Schema.Struct({
  id,
  status: Schema.Literals(["active", "removed"]),
  untilCompaction: Schema.optionalKey(Schema.Boolean),
});

/** The skills and temporary instructions of one chat, for its agent. */
export interface EphemeralInstructionControl {
  list(signal: AbortSignal): Promise<readonly Item[]>;
  add(
    input: { readonly text: string; readonly untilCompaction: boolean },
    signal: AbortSignal,
  ): Promise<string>;
  setUntilCompaction(
    input: { readonly id: string; readonly untilCompaction: boolean },
    signal: AbortSignal,
  ): Promise<void>;
  remove(id: string, signal: AbortSignal): Promise<void>;
}
