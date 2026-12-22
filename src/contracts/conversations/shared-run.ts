import { Option, Schema } from "effect";
import { MessageSender, senderLabels } from "./message-sender";

/** Names one run and the people in it. Passing it back confirms ending exactly that. */
export const SharedRunConfirmation = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(64),
);

/** A run that other people started or wrote in. Ending it ends their work too. */
export const SharedRun = Schema.Struct({
  confirmation: SharedRunConfirmation,
  /** Present when someone else started it. */
  startedBy: Schema.optionalKey(MessageSender),
  /** Other people who wrote in it, without the one who started it. */
  joinedBy: Schema.Array(MessageSender),
});
export interface SharedRun extends Schema.Schema.Type<typeof SharedRun> {}

/** Input of every command that ends a run. Without it, a shared run is left alone. */
export const confirmSharedRunField = {
  confirmSharedRun: Schema.optionalKey(SharedRunConfirmation),
};

export const sharedRunGuidance =
  "If other people started or joined the run, nothing is stopped: the error names them and gives a confirmSharedRun value for exactly that run. Stopping ends their work too, so ask the user first, then repeat with it. If the people change or the run ends, that value stops nothing.";

/** Every error that can refuse a stop carries this, so each caller can ask its own way. */
export const sharedRunField = { sharedRun: Schema.optionalKey(SharedRun) };

const refusal = Schema.decodeUnknownOption(Schema.Struct({ sharedRun: SharedRun }));
/** Whose work a failed stop would have ended, if that is why it failed. */
export const sharedRunOf = (error: Error): SharedRun | undefined =>
  Option.getOrUndefined(refusal(error))?.sharedRun;
/** Carries the refusal from one error to the next. */
export const keepSharedRun = (error: Error) => {
  const sharedRun = sharedRunOf(error);
  return sharedRun ? { sharedRun } : null;
};

/** "Bob Lee, Carol Diaz and 2 other people". People with neither name nor ID are only counted. */
function list(people: readonly string[]) {
  const items = people.filter(Boolean).slice(0, 3);
  const others = people.length - items.length;
  if (others === 1) items.push(items.length ? "one other person" : "someone else");
  else if (others > 1) items.push(`${others} other people`);
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** Plain sentences naming the other people. `quote` marks where each name starts and ends. */
export function describeSharedRun(
  { startedBy, joinedBy }: SharedRun,
  quote = (name: string) => name,
) {
  const label = senderLabels(startedBy ? [startedBy, ...joinedBy] : joinedBy);
  const call = (person: MessageSender) => (person.name || person.id ? quote(label(person)) : "");
  const joined = joinedBy.length ? list(joinedBy.map(call)) : undefined;
  if (!startedBy) return `This run includes messages from ${joined}.`;
  const started = `${call(startedBy) || "Someone else"} started this run.`;
  return joined ? `${started} It also includes messages from ${joined}.` : started;
}
