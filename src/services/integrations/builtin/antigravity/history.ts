import { Schema } from "effect";
import type { IntegrationHistory, SessionBinding } from "../../../../integration-sdk";
import { toJsonValue } from "../../../../utils/to-json-value";
import { listMessages, MessageQuery, readMessage } from "../../history-sources";
import { Conversation, type Notice } from "./conversation";
import { findTranscript, hasNativeSession, readTranscript } from "./native";
import { contextOf, olderPage, pageOf, usageOf } from "./snapshot";
import { sessionNotes, type Notes } from "./store";

export const pendingPrefix = "pending:";
export const isPendingRef = (nativeRef: string) => nativeRef.startsWith(pendingPrefix);

export const deleted: Notice = {
  id: "antigravity-transcript-missing",
  tone: "warning",
  title: "Antigravity no longer has this conversation",
  detail:
    "Antigravity’s local record of this conversation is missing. Antigravity doesn’t remember what was said here. A new message starts over.",
};

const damaged = (path: string): Notice => ({
  id: "antigravity-transcript-unreadable",
  tone: "warning",
  title: "Part of this conversation can’t be read",
  detail: `Messages may be missing above. Antigravity’s transcript file is damaged, or has a format this version of Cake doesn’t know. ${path}`,
});

export interface SavedConversation {
  readonly conversation: Conversation;
  readonly notes: Notes;
  /** Cake read everything there is. Otherwise it cannot tell what Antigravity already did. */
  readonly whole: boolean;
  /** Whether Antigravity has a transcript or database for this session. */
  readonly found: boolean;
  /** Whether a message reached Antigravity, even if Cake cannot show it. */
  readonly hasInput: (turnId: string) => boolean;
}

/**
 * Loads a session as Antigravity saved it, without starting `agy`. `existing` says that it began
 * outside Cake or already had a real Antigravity session ID.
 */
export async function loadConversation(
  env: NodeJS.ProcessEnv,
  dataDir: string | undefined,
  nativeRef: string,
  existing = false,
): Promise<SavedConversation> {
  const notes = await sessionNotes(dataDir, nativeRef).read();
  if (isPendingRef(nativeRef)) {
    const conversation = Conversation.from([]);
    return {
      conversation,
      notes,
      whole: true,
      found: false,
      hasInput: (turnId) => notes.turnIds?.includes(turnId) === true,
    };
  }
  const [transcript, exists] = await Promise.all([
    readTranscript(env, nativeRef),
    hasNativeSession(env, nativeRef),
  ]);
  const lost = notes.lost === true || (!exists && (existing || notes.turn !== undefined));
  const conversation = Conversation.from(
    transcript?.entries ?? [],
    notes.turn?.complete ? notes.turn.id : undefined,
    lost ? deleted : undefined,
  );
  if (transcript && !transcript.whole) conversation.notice(damaged(transcript.path));
  const knownTurns = new Set(notes.turnIds ?? []);
  return {
    conversation,
    notes: lost ? { ...notes, lost } : notes,
    whole: transcript ? transcript.whole : !lost,
    found: exists,
    hasInput: (turnId) => knownTurns.has(turnId) || (transcript?.hasInput(turnId) ?? false),
  };
}

/**
 * Reads Antigravity's own transcripts without starting `agy`, so sessions stay readable while
 * Antigravity is turned off, missing, or signed out.
 */
export function antigravityHistory(
  env: NodeJS.ProcessEnv,
  dataDir: () => string | undefined,
): IntegrationHistory {
  const load = async ({ nativeRef }: SessionBinding) => {
    const saved = await loadConversation(env, dataDir(), nativeRef);
    return saved.found || saved.notes.lost || isPendingRef(nativeRef) ? saved : undefined;
  };
  const required = async (binding: SessionBinding) => {
    const loaded = await load(binding);
    if (!loaded) throw new Error("Antigravity has no conversation with this ID");
    return loaded;
  };
  return {
    async inspect(binding) {
      const loaded = await load(binding);
      if (!loaded) return undefined;
      const { conversation, notes } = loaded;
      const { model } = conversation;
      const usage = usageOf(notes.usage);
      const contextMetadata = contextOf(notes.usage);
      return {
        messages: conversation.messages,
        streaming: false,
        ...pageOf(conversation.parts),
        ...(usage ? { usage } : null),
        ...(contextMetadata ? { contextMetadata } : null),
        ...(model ? { model: { provider: "antigravity", modelId: model, name: model } } : null),
      };
    },
    async contextMetadata({ nativeRef }) {
      return contextOf((await sessionNotes(dataDir(), nativeRef).read()).usage);
    },
    async page(binding, _workingDirectory, cursor) {
      return olderPage((await required(binding)).conversation, cursor);
    },
    transcriptFile: ({ nativeRef }) => findTranscript(env, nativeRef),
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
      return loaded?.hasInput(turnId) ? "consumed" : undefined;
    },
  };
}
