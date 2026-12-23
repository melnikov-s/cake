import { Schema } from "effect";
import type { IntegrationHistory, SessionBinding } from "../../../../integration-sdk";
import { toJsonValue } from "../../../../utils/to-json-value";
import { listMessages, MessageQuery, readMessage } from "../../history-sources";
import { Conversation, type Notice } from "./conversation";
import { nativeId } from "./input";
import { readTranscript } from "./native";
import { contextOf, olderPage, pageOf, usageOf } from "./snapshot";
import { sessionNotes, type Notes } from "./store";

export const deleted: Notice = {
  id: "claude-transcript-missing",
  tone: "warning",
  title: "Claude Code no longer has this conversation",
  detail:
    "Claude Code deletes conversations it hasn’t used for 30 days, unless cleanupPeriodDays in its settings is higher. Claude doesn’t remember what was said here. A new message starts over.",
};
const damaged = (path: string): Notice => ({
  id: "claude-transcript-unreadable",
  tone: "warning",
  title: "Part of this conversation can’t be read",
  detail: `Messages may be missing above. Claude Code’s file is damaged, or has a format this version of Cake doesn’t know. ${path}`,
});

export interface SavedConversation {
  readonly conversation: Conversation;
  readonly notes: Notes;
  /** Cake read everything there is. Otherwise it cannot tell what Claude already did. */
  readonly whole: boolean;
  /** Whether Claude Code has a file for this session. */
  readonly found: boolean;
  /** Whether a message reached Claude, even if Cake cannot show it. */
  readonly hasInput: (uuid: string) => boolean;
}

/**
 * A session as Claude Code saved it, with a warning wherever that is not all of it. `existing`
 * says that it began as a copy or outside Cake, so it had a file from the start.
 */
export async function loadConversation(
  env: NodeJS.ProcessEnv,
  dataDir: string | undefined,
  nativeRef: string,
  existing = false,
): Promise<SavedConversation> {
  const [transcript, notes] = await Promise.all([
    readTranscript(env, nativeRef),
    sessionNotes(dataDir, nativeRef).read(),
  ]);
  // Claude Code had a file once Claude answered anything.
  const lost = notes.lost === true || (!transcript && (existing || notes.turn !== undefined));
  const conversation = Conversation.from(
    transcript?.entries ?? [],
    notes.turn?.complete ? notes.turn.uuid : undefined,
    lost ? deleted : undefined,
  );
  if (transcript && !transcript.whole) conversation.notice(damaged(transcript.path));
  return {
    conversation,
    notes: lost ? { ...notes, lost } : notes,
    whole: transcript ? transcript.whole : !lost,
    found: transcript !== undefined,
    hasInput: transcript?.hasInput ?? (() => false),
  };
}

/**
 * Reads Claude Code's own transcripts. It never starts `claude` or loads the Agent SDK, so
 * sessions stay readable while Claude is turned off, missing or signed out.
 */
export function claudeHistory(
  env: NodeJS.ProcessEnv,
  dataDir: () => string | undefined,
): IntegrationHistory {
  const load = async ({ nativeRef, sessionId }: SessionBinding) => {
    const saved = await loadConversation(env, dataDir(), nativeRef);
    // Cake created the session itself if the IDs match, and Claude Code saves nothing before
    // the first message. An ID typed by the user must exist.
    return saved.found || saved.notes.lost || nativeRef === sessionId ? saved : undefined;
  };
  const required = async (binding: SessionBinding) => {
    const loaded = await load(binding);
    if (!loaded) throw new Error("Claude Code has no conversation with this ID");
    return loaded;
  };
  return {
    async inspect(binding) {
      const loaded = await load(binding);
      if (!loaded) return undefined;
      const { conversation, notes } = loaded;
      const { model } = conversation;
      const usage = usageOf(conversation, notes.usage);
      const contextMetadata = contextOf(conversation, notes.usage);
      return {
        messages: conversation.messages,
        streaming: false,
        ...pageOf(conversation.parts),
        ...(usage ? { usage } : null),
        ...(contextMetadata ? { contextMetadata } : null),
        ...(model ? { model: { provider: "claude", modelId: model, name: model } } : null),
      };
    },
    async page(binding, _workingDirectory, cursor) {
      return olderPage((await required(binding)).conversation, cursor);
    },
    async listMessages(binding, _workingDirectory, query) {
      const { messages } = (await required(binding)).conversation;
      return toJsonValue(
        listMessages(binding.sessionId, messages, Schema.decodeUnknownSync(MessageQuery)(query)),
      );
    },
    async readMessage(binding, _workingDirectory, query) {
      const { messages } = (await required(binding)).conversation;
      return toJsonValue(
        readMessage(binding.sessionId, messages, Schema.decodeUnknownSync(MessageQuery)(query)),
      );
    },
    async receipt(binding, _workingDirectory, turnId) {
      const loaded = await load(binding);
      return loaded?.hasInput(nativeId(turnId)) ? "consumed" : undefined;
    },
  };
}
