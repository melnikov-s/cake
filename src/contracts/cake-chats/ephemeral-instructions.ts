import { Schema } from "effect";

/**
 * Ephemeral project instructions: the skills and temporary instructions that are active in one
 * permanent chat or side chat until they are closed.
 */
const epochMillis = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const By = Schema.Literals(["user", "agent"]);
export type EphemeralInstructionActor = typeof By.Type;

export const EPHEMERAL_INSTRUCTION_MAX = 20_000;

export const EphemeralInstruction = Schema.Struct({
  id: Schema.String.check(Schema.isUUID(4)),
  kind: Schema.Literals(["skill", "instruction"]),
  /** Skills only. */
  name: Schema.optionalKey(Schema.NonEmptyString),
  /** A skill's SKILL.md without its header, as it was when it was run. */
  text: Schema.NonEmptyString,
  addedBy: By,
  addedAt: epochMillis,
  /** From then on it counts as closed by the user. */
  endsAt: Schema.optionalKey(epochMillis),
  /** Its text can still be in the agent's context, until the chat starts a fresh one. */
  closedBy: Schema.optionalKey(By),
  /** The session whose context has the text. Absent while it waits for the next user message. */
  sourceSessionId: Schema.optionalKey(Schema.NonEmptyString),
});
export interface EphemeralInstruction extends Schema.Schema.Type<typeof EphemeralInstruction> {}

export const isActiveInstruction = (
  { closedBy, endsAt }: Pick<EphemeralInstruction, "closedBy" | "endsAt">,
  now: number,
) => closedBy === undefined && (endsAt === undefined || endsAt > now);

/** What the user can do with them. */
export const EphemeralInstructionChange = Schema.TaggedUnion({
  Add: {
    text: Schema.Trim.pipe(
      Schema.check(Schema.isMinLength(1), Schema.isMaxLength(EPHEMERAL_INSTRUCTION_MAX)),
    ),
  },
  /** Without `endsAt` it stays active until someone closes it. */
  SetEnd: { id: EphemeralInstruction.fields.id, endsAt: Schema.optionalKey(epochMillis) },
  Close: { id: EphemeralInstruction.fields.id },
});
export type EphemeralInstructionChange = typeof EphemeralInstructionChange.Type;
