import { rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Option, Schema, Struct } from "effect";
import { countDiskWrite } from "../../../diagnostics/disk-write-ledger";
import { isContinuation } from "./input";
import { readActive, type ActiveMessage, type Block, type Fields } from "./native";

const isString = Schema.is(Schema.String);
const SavedMessage = Schema.Struct({
  message: Schema.Record(Schema.String, Schema.Unknown),
});
const messageOf = (fields: Fields) =>
  Option.match(Schema.decodeUnknownOption(SavedMessage)(fields), {
    onNone: (): Fields => ({}),
    onSome: ({ message }) => message,
  });
const SavedBlocks = Schema.Array(Schema.Record(Schema.String, Schema.Unknown));
const Prompt = Schema.Struct({ attachment: Schema.Struct({ prompt: Schema.Unknown }) });

const textOf = (content: string | readonly Block[]) =>
  isString(content) ? content : content.map(({ text }) => text ?? "").join("\n");
const printed = (message: ActiveMessage | undefined) =>
  message?.entry.role === "user" &&
  textOf(message.entry.content).trimStart().startsWith("<local-command-std");
const toolBlocks = /tool_(?:use|result)$/;
const usesTools = ({ entry: { content } }: ActiveMessage) =>
  !isString(content) && content.some(({ type }) => toolBlocks.test(type));

/** The message as Claude should still see it, or `undefined` if none of it is dialogue. */
function dialogue(
  { entry, fields }: ActiveMessage,
  next: ActiveMessage | undefined,
): Fields | undefined {
  const { role, content, synthetic, steered, apiError, model } = entry;
  if (role === "compaction") return messageOf(fields);
  if (role === "assistant") {
    if (apiError || model === "<synthetic>") return undefined;
    const message = messageOf(fields);
    const blocks = Option.getOrElse(Schema.decodeUnknownOption(SavedBlocks)(message.content), () =>
      isString(content) ? [{ type: "text", text: content }] : [],
    ).filter(({ type, text }) => type === "text" && isString(text) && text.trim() !== "");
    if (!blocks.length) return undefined;
    return {
      ...message,
      content: blocks,
      stop_reason: message.stop_reason === "tool_use" ? "end_turn" : message.stop_reason,
      // Claude Code measures the context by this, and would compact one that is no longer full.
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
    };
  }
  // Claude never reads a local command such as /context. One that it does read is followed by
  // the command's instructions or by a reply.
  const local =
    textOf(content).trimStart().startsWith("<command-") &&
    !(next?.entry.role === "assistant" || next?.entry.synthetic);
  if (synthetic || isContinuation(content) || local) return undefined;
  if (steered)
    return Option.match(Schema.decodeUnknownOption(Prompt)(fields), {
      onNone: () => undefined,
      onSome: ({ attachment }) => ({ role: "user", content: attachment.prompt }),
    });
  return messageOf(fields);
}

/** The lines of a transcript that holds only the dialogue, under the same message IDs. */
function dialogueLines(messages: readonly ActiveMessage[], sessionId: string): readonly Fields[] {
  let parentUuid: string | null = null;
  return messages.flatMap((active, index): Fields[] => {
    if (usesTools(active) && active.entry.role === "user") return [];
    if (printed(active)) return [];
    const message = dialogue(active, messages[index + 1]);
    if (!message) return [];
    const { uuid, role } = active.entry;
    const line = {
      ...Struct.omit(active.fields, ["attachment", "toolUseResult", "logicalParentUuid"]),
      type: role === "assistant" ? "assistant" : "user",
      message,
      uuid,
      parentUuid,
      sessionId,
      isSidechain: false,
    };
    parentUuid = uuid;
    return [line];
  });
}

/**
 * Writes the dialogue of a Claude session to a new one that `claude --resume` can continue.
 * Claude Code has no command for this. The original file is only read. Returns the last line that
 * was read from it, or `undefined` if there is no tool activity to remove. `known` are messages
 * that must be there: Claude Code can take a moment to save the latest.
 */
export async function writePruned(
  env: NodeJS.ProcessEnv,
  from: string,
  to: string,
  known: readonly string[],
): Promise<string | undefined> {
  let active = await readActive(env, from);
  const saved = () => known.every((id) => active?.hasSaved(id));
  for (let attempt = 0; attempt < 20 && !saved(); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    active = await readActive(env, from);
  }
  if (!saved()) throw new Error("Claude Code hasn’t saved the latest messages.");
  if (!active?.last || !active.messages.some(usesTools)) return undefined;
  const lines = dialogueLines(active.messages, to);
  if (lines[0]?.type !== "user")
    throw new Error("The conversation has no message from you to start with.");
  // In the same directory, because that is where Claude Code looks for it.
  const path = join(dirname(active.path), `${to}.jsonl`);
  const source = lines.map((line) => `${JSON.stringify(line)}\n`).join("");
  await writeFile(`${path}.new`, source, { mode: 0o600, flush: true });
  countDiskWrite(path, source);
  await rename(`${path}.new`, path);
  return active.last;
}
