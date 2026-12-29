import { Effect, Struct } from "effect";
import {
  isActiveInstruction,
  type EphemeralInstruction,
  type EphemeralInstructionActor,
} from "../../contracts/cake-chats/ephemeral-instructions";
import { ChatMemoryStorage, type ChatScope } from "../../services/storage/ChatMemoryStorage";

export type Items = readonly EphemeralInstruction[];

/** A skill that was run in a chat, as its agent got it. */
export interface LoadedSkill {
  readonly name: string;
  readonly text: string;
  readonly by: EphemeralInstructionActor;
}

/** Running a skill again renews its text and shows that it is still needed. It is one item, however
 * often it is run. */
export function withSkill(
  items: Items,
  { name, text, by }: LoadedSkill,
  sourceSessionId: string,
  now: number,
): Items {
  const known = items.find((item) => item.kind === "skill" && item.name === name);
  if (known && isActiveInstruction(known))
    return items.map((item) =>
      item === known ? { ...Struct.omit(item, ["untilCompaction"]), text, sourceSessionId } : item,
    );
  return [
    ...items.filter((item) => item !== known),
    {
      id: known?.id ?? crypto.randomUUID(),
      kind: "skill",
      name,
      text,
      addedBy: by,
      addedAt: now,
      sourceSessionId,
    },
  ];
}

const activeItem = (items: Items, id: string) => {
  const found = items.find((item) => item.id === id && isActiveInstruction(item));
  if (!found) throw new Error("That skill or instruction is no longer active");
  return found;
};

export function withUntilCompaction(items: Items, id: string, untilCompaction: boolean): Items {
  const found = activeItem(items, id);
  return items.map((item) =>
    item === found
      ? {
          ...Struct.omit(item, ["untilCompaction"]),
          ...(untilCompaction ? { untilCompaction } : null),
        }
      : item,
  );
}

/** One that the agent never got is gone at once. */
export function withClosed(items: Items, id: string, closedBy: EphemeralInstructionActor): Items {
  const found = activeItem(items, id);
  return found.sourceSessionId === undefined
    ? items.filter((item) => item !== found)
    : items.map((item) => (item === found ? { ...item, closedBy } : item));
}

/** Whether the next message needs a context without something the user closed. What the agent
 * removed itself can stay there until another reason starts a fresh one. */
export const needsFreshContext = (items: Items, sourceSessionId: string) =>
  items.some((item) => item.sourceSessionId === sourceSessionId && item.closedBy === "user");

/** What a fresh context goes on with, and what ends with the old one. An instruction that the agent
 * never got is carried once, whatever was chosen for it. */
export function forFreshContext(items: Items) {
  const goesOn = (item: EphemeralInstruction) =>
    isActiveInstruction(item) && !(item.untilCompaction && item.sourceSessionId !== undefined);
  return { carried: items.filter(goesOn), dropped: items.filter((item) => !goesOn(item)) };
}

/** A new session got `carried` in its prompt, and was told that `dropped` are off. */
export function inNewSource(
  items: Items,
  { carried, dropped }: { readonly carried: Items; readonly dropped: Items },
  sourceSessionId: string,
): Items {
  const got = new Set(carried.map(({ id }) => id));
  const gone = new Set(dropped.map(({ id }) => id));
  return items
    .filter(({ id }) => !gone.has(id))
    .map((item) => (got.has(item.id) ? { ...item, sourceSessionId } : item));
}

const named = ({ kind, name, text }: EphemeralInstruction) =>
  kind === "skill"
    ? `the skill ${name}`
    : `the instruction ${JSON.stringify(text.replace(/\s+/g, " ").trim().slice(0, 200))}`;
const quotedItem = (item: EphemeralInstruction) =>
  [
    `<ephemeral-instruction id="${item.id}" kind="${item.kind}"${item.name ? ` name=${JSON.stringify(item.name)}` : ""} added-by="${item.addedBy}">`,
    item.text.trim(),
    "</ephemeral-instruction>",
  ].join("\n");

/** Ends the system prompt of a new session of the chat. */
export function ephemeralInstructionsPrompt(carried: Items, dropped: Items) {
  const off = dropped.filter(({ sourceSessionId }) => sourceSessionId !== undefined);
  return [
    ...(carried.length
      ? [
          "## Active skills and temporary instructions",
          "These were already active in this chat before your context was compacted. Keep following them. Do not start a skill over: go on from where the conversation is.",
          ...carried.map(quotedItem),
        ]
      : []),
    ...(off.length
      ? [
          `These no longer apply: ${off.map(named).join(", ")}. Earlier messages may still show their style. Do not continue it.`,
        ]
      : []),
  ].join("\n\n");
}

/** Goes with the user's next message after they added these. */
export const addedInstructionsNote = (items: Items) =>
  [
    "The user added this for this chat. Follow it until it is closed.",
    ...items.map(quotedItem),
  ].join("\n");

/** Remembers that the text of these reached the agent. */
export const given = Effect.fn("EphemeralInstructions.given")(function* (
  scope: ChatScope,
  items: Items,
  sourceSessionId: string,
) {
  if (!items.length) return;
  yield* (yield* ChatMemoryStorage).changeEphemeralInstructions(scope, (saved) =>
    inNewSource(saved, { carried: items, dropped: [] }, sourceSessionId),
  );
});

/** A forked side chat goes on with what its parent's context had, and then has its own. */
export const copyToFork = Effect.fn("EphemeralInstructions.copyToFork")(function* (
  parent: ChatScope,
  from: { readonly sessionId: string; readonly until: number },
  fork: ChatScope,
  sourceSessionId: string,
) {
  const memory = yield* ChatMemoryStorage;
  const copied = (yield* memory.ephemeralInstructions(parent)).flatMap((item) =>
    item.sourceSessionId === from.sessionId && item.addedAt <= from.until
      ? [{ ...item, id: crypto.randomUUID(), sourceSessionId }]
      : [],
  );
  if (copied.length) yield* memory.changeEphemeralInstructions(fork, () => copied);
});
