import { Schema } from "effect";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import {
  EphemeralInstructionAdd,
  EphemeralInstructionChanged,
  EphemeralInstructionListed,
  EphemeralInstructionRemove,
  EphemeralInstructionSetUntilCompaction,
  type EphemeralInstructionControl,
} from "../../contracts/cake-chats/ephemeral-instruction-operations";

const topic = "ephemeral-instructions";
export const ephemeralInstructionCommands = ["list", "add", "set-until-compaction", "remove"].map(
  (name) => `${topic}.${name}`,
);
const id = "00000000-0000-4000-8000-000000000001";
const iso = (at: number) => new Date(at).toISOString();
const scope =
  "They apply only to you in this chat, never to a session or subagent you start. If one of those needs the same, say so in its assignment.";

export const createEphemeralInstructionOperations = (
  control: EphemeralInstructionControl,
): CakeOperationDefinition[] => [
  {
    command: "ephemeral-instructions.list",
    topic,
    summary: "List the skills and temporary instructions active in this chat",
    guidance: [
      "Every skill that you or the user runs here is active until someone closes it. The user opens the same list from its number in the message box.",
      scope,
    ],
    inputSchema: Schema.Struct({}),
    outputSchema: EphemeralInstructionListed,
    truncateResultText: false,
    examples: [{ input: {} }],
    result:
      "Each with its ID, full text, who added it and whether it ends with the next compaction.",
    execute: async (_input, { signal }) => ({
      active: (await control.list(signal)).map(
        ({ id: itemId, kind, name, text, addedBy, addedAt, untilCompaction }) => ({
          id: itemId,
          kind,
          ...(name ? { name } : null),
          text,
          addedBy,
          addedAt: iso(addedAt),
          untilCompaction: untilCompaction ?? false,
        }),
      ),
    }),
  },
  {
    command: "ephemeral-instructions.add",
    topic,
    summary: "Add a temporary instruction to this chat",
    guidance: [
      "Use it when the user wants something to hold only for now, such as how you answer while you discuss an idea. It also holds after your context is compacted, unless you set untilCompaction. Put what should always hold into the instructions in Settings instead, if the user asks for that.",
      "Write it as an instruction to yourself that makes sense without this conversation. Do not add a skill you ran: it is active already.",
      scope,
    ],
    inputSchema: EphemeralInstructionAdd,
    outputSchema: EphemeralInstructionChanged,
    examples: [
      { input: { text: "Answer in plain language, without technical terms." } },
      {
        input: { text: "Quote the log lines you rely on.", untilCompaction: true },
        description: "Only while your current context lasts",
      },
    ],
    result: "Its ID. It is active from now on.",
    async execute(input, { signal }) {
      const { text, untilCompaction = false } =
        Schema.decodeUnknownSync(EphemeralInstructionAdd)(input);
      const added = await control.add({ text, untilCompaction }, signal);
      return { id: added, status: "active", untilCompaction };
    },
  },
  {
    command: "ephemeral-instructions.set-until-compaction",
    topic,
    summary: "Keep a skill or temporary instruction only until the next compaction, or undo that",
    guidance: [
      "Until then it stays active and you keep following it. It starts no fresh context by itself. The next one starts without it, whatever the reason, and names it as no longer active.",
      "Running the skill again undoes it. The user has the same choice in that list in the message box.",
    ],
    inputSchema: EphemeralInstructionSetUntilCompaction,
    outputSchema: EphemeralInstructionChanged,
    examples: [
      { input: { id, untilCompaction: true } },
      { input: { id, untilCompaction: false }, description: "Undo it" },
    ],
    result: "Its ID and the choice. It is still active.",
    async execute(input, { signal }) {
      const { id: itemId, untilCompaction } = Schema.decodeUnknownSync(
        EphemeralInstructionSetUntilCompaction,
      )(input);
      await control.setUntilCompaction({ id: itemId, untilCompaction }, signal);
      return { id: itemId, status: "active", untilCompaction };
    },
  },
  {
    command: "ephemeral-instructions.remove",
    topic,
    summary: "Remove a skill or temporary instruction that has done its job",
    guidance: [
      "Remove a skill that you loaded yourself as soon as its job is finished, or if you only opened it to look at it. Do not wait to be asked. Remove one that the user started to change how you talk only when they ask.",
      "It leaves the list at once. Its text stays in your context until the next compaction, so stop following it yourself.",
    ],
    inputSchema: EphemeralInstructionRemove,
    outputSchema: EphemeralInstructionChanged,
    examples: [{ input: { id } }],
    result: "Its ID. It is not active any more.",
    async execute(input, { signal }) {
      const { id: itemId } = Schema.decodeUnknownSync(EphemeralInstructionRemove)(input);
      await control.remove(itemId, signal);
      return { id: itemId, status: "removed" };
    },
  },
];
