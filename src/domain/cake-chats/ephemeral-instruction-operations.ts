import { Schema } from "effect";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import {
  EphemeralInstructionAdd,
  EphemeralInstructionChanged,
  EphemeralInstructionListed,
  EphemeralInstructionRemove,
  EphemeralInstructionSetEnd,
  type EphemeralInstructionControl,
} from "../../contracts/cake-chats/ephemeral-instruction-operations";

const topic = "ephemeral-instructions";
export const ephemeralInstructionCommands = ["list", "add", "set-end", "remove"].map(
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
      "Every skill that you or the user runs here is active until someone closes it. The user sees the same list above the message box.",
      scope,
    ],
    inputSchema: Schema.Struct({}),
    outputSchema: EphemeralInstructionListed,
    truncateResultText: false,
    examples: [{ input: {} }],
    result: "Each with its ID, full text, who added it and its end time if it has one.",
    execute: async (_input, { signal }) => ({
      active: (await control.list(signal)).map(
        ({ id: itemId, kind, name, text, addedBy, addedAt, endsAt }) => ({
          id: itemId,
          kind,
          ...(name ? { name } : null),
          text,
          addedBy,
          addedAt: iso(addedAt),
          ...(endsAt === undefined ? null : { endsAt: iso(endsAt) }),
        }),
      ),
    }),
  },
  {
    command: "ephemeral-instructions.add",
    topic,
    summary: "Add a temporary instruction to this chat",
    guidance: [
      "Use it when the user wants something to hold only for now, such as how you answer while you discuss an idea. It also holds after your context is compacted. Put what should always hold into the instructions in Settings instead, if the user asks for that.",
      "Write it as an instruction to yourself that makes sense without this conversation. Do not add a skill you ran: it is active already.",
      scope,
    ],
    inputSchema: EphemeralInstructionAdd,
    outputSchema: EphemeralInstructionChanged,
    examples: [
      { input: { text: "Answer in plain language, without technical terms." } },
      {
        input: { text: "Do not start new sessions.", endsAt: "2030-01-01T18:00:00.000Z" },
        description: "Until a time",
      },
    ],
    result: "Its ID. It is active from now on.",
    async execute(input, { signal }) {
      const { text, endsAt } = Schema.decodeUnknownSync(EphemeralInstructionAdd)(input);
      const end = endsAt === undefined ? undefined : Date.parse(endsAt);
      const added = await control.add({ text, endsAt: end }, signal);
      return {
        id: added,
        status: "active",
        ...(end === undefined ? null : { endsAt: iso(end) }),
      };
    },
  },
  {
    command: "ephemeral-instructions.set-end",
    topic,
    summary: "Set or clear when a skill or temporary instruction ends",
    guidance: ["At its end time it closes by itself, as if the user had closed it."],
    inputSchema: EphemeralInstructionSetEnd,
    outputSchema: EphemeralInstructionChanged,
    examples: [
      { input: { id, endsAt: "2030-01-01T18:00:00.000Z" } },
      { input: { id, endsAt: null }, description: "No end time" },
    ],
    result: "Its ID and end time.",
    async execute(input, { signal }) {
      const { id: itemId, endsAt } = Schema.decodeUnknownSync(EphemeralInstructionSetEnd)(input);
      const end = endsAt === null ? undefined : Date.parse(endsAt);
      await control.setEnd({ id: itemId, endsAt: end }, signal);
      return {
        id: itemId,
        status: "active",
        ...(end === undefined ? null : { endsAt: iso(end) }),
      };
    },
  },
  {
    command: "ephemeral-instructions.remove",
    topic,
    summary: "Remove a skill or temporary instruction that has done its job",
    guidance: [
      "Remove a skill once its job is finished, or if you only opened it to look at it. Remove one that the user started to change how you talk only when they ask.",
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
