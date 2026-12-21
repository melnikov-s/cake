import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import {
  createSession,
  ROOT_CONVERSATION_ID,
  type Session,
  type Storage,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { access } from "node:fs/promises";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import type {
  PiSessionSummary,
  PiSessionPreview,
} from "../../contracts/conversations/session-contract";
import { ChatMetadataDoc } from "./durable-chat-metadata";
import { readDurableOriginalPage } from "./durable-chat-history";
import { durableChatDatabase } from "./durable-chat-location";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import type { SharedTodoPosition } from "../../contracts/projects/shared-todo-conversation";
import { readSharedTodoRanges, readSharedTodoEvidence } from "./durable-shared-todo";
import { TaskAttributionDoc } from "./durable-task-attribution";

/** Read through the SDK owner's existing connection without acquiring another storage
 * writer for migrations or checkpointing the active database on every inspection. */
export function createDurableChatCatalog(
  directory: string,
  session: Pick<Session, "snapshot">,
  storage: Storage,
  sessionId = CAKE_CHAT_SESSION_ID,
) {
  return {
    todoRanges(
      todo: ProjectTodo,
      signal: AbortSignal,
      before: SharedTodoPosition | undefined,
      limit: number,
    ) {
      return readSharedTodoRanges(session, storage, sessionId, todo, signal, before, limit);
    },
    todoEvidence(todo: ProjectTodo, signal: AbortSignal) {
      return readSharedTodoEvidence(session, storage, sessionId, todo, signal);
    },
    async todoCorrectionRevision(signal: AbortSignal) {
      const attribution = await session.snapshot(
        TaskAttributionDoc,
        ROOT_CONVERSATION_ID,
        withAbortSignal(signal, BACKGROUND_CONTEXT),
      );
      return attribution?.correctionRevision ?? 0;
    },
    async summary(): Promise<PiSessionSummary> {
      const metadata = await session.snapshot(
        ChatMetadataDoc,
        ROOT_CONVERSATION_ID,
        BACKGROUND_CONTEXT,
      );
      return {
        id: sessionId,
        resolved: false,
        title: "Cake Chat",
        created: metadata?.createdAt ?? new Date().toISOString(),
        modified: metadata?.modifiedAt ?? new Date().toISOString(),
        messageCount: metadata?.messageCount ?? 0,
        ...(metadata?.contextMetadata ? { contextMetadata: metadata.contextMetadata } : null),
      };
    },
    async preview(): Promise<PiSessionPreview> {
      return {
        workspacePath: directory,
        sessionId,
        sessionFile: durableChatDatabase(directory),
        parts: (
          await readDurableOriginalPage({
            entries: (query, limit, cursor, context) =>
              storage.scanEntries(
                { ...query, conversationId: ROOT_CONVERSATION_ID },
                limit,
                cursor,
                context,
              ),
          })
        ).parts,
      };
    },
  };
}

/** Readers use the SDK's document kernel, not a Harness: discovery cannot create a
 * conversation, load providers, resume tasks, or run scheduler recovery cleanup. */
export async function readDurableRoot<A>(
  directory: string,
  evaluate: (session: Session, storage: Storage) => Promise<A>,
): Promise<A | undefined> {
  const path = durableChatDatabase(directory);
  try {
    await access(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  const storage = await openNodeSqliteStorage(path);
  const session = createSession(storage);
  try {
    if (!(await storage.conversation(ROOT_CONVERSATION_ID, BACKGROUND_CONTEXT))) return undefined;
    return await evaluate(session, storage);
  } finally {
    await session.close(BACKGROUND_CONTEXT);
  }
}

export function readDurableChatSummary(
  directory: string,
  sessionId = CAKE_CHAT_SESSION_ID,
): Promise<PiSessionSummary | undefined> {
  return readDurableRoot(directory, (session, storage) =>
    createDurableChatCatalog(directory, session, storage, sessionId).summary(),
  );
}

export function readDurableChatPreview(
  directory: string,
  sessionId = CAKE_CHAT_SESSION_ID,
): Promise<PiSessionPreview | undefined> {
  return readDurableRoot(directory, (session, storage) =>
    createDurableChatCatalog(directory, session, storage, sessionId).preview(),
  );
}
