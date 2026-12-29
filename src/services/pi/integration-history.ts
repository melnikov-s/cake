import { join } from "node:path";
import { type Context, Schema, Stream } from "effect";
import type { IntegrationHistory, SessionBinding } from "../../integration-sdk";
import {
  MessageListInput,
  MessageReadInput,
} from "../../contracts/conversations/message-reference";
import type { PiSessionSummary } from "../../contracts/conversations/session-contract";
import type {
  CakeSessionRuntimes,
  SessionIdentityLocation,
  SessionRuntimeError,
  SessionRuntimeQuery,
  SessionRuntimeTarget,
} from "../integrations/CakeSessionRuntimes";
import { sessionFileIdsAt, type SessionFilesError } from "../storage/session-files";
import { piAgentDirectory } from "./PiPaths";
import * as originals from "./PiMessageHistory";
import { piMessages, piJson, piOptions } from "./integration-projection";
import {
  findSessionFile,
  forkWorkspaceSession,
  loadWorkspacePiSessionPreview,
  streamWorkspaceSessionIds,
  streamWorkspaceSessions,
  type WorkspacePiSessionPreviewOptions,
} from "./runtime/session-discovery";
import { contextOfCall, runInOperationWith } from "../../utils/promise-operation";

const listQuery = Schema.Struct({
  ...MessageListInput.fields,
  entryId: Schema.optionalKey(Schema.NonEmptyString),
});
const readQuery = Schema.Struct({
  entryId: Schema.NonEmptyString,
  offset: MessageReadInput.fields.offset,
  maxChars: MessageReadInput.fields.maxChars,
  presentation: MessageReadInput.fields.presentation,
});

/** The adapter keeps the native history, render provenance and
 * one-observation handoff. Only serializable projections leave the integration. */
export function makePiHistory(
  services: Context.Context<never>,
  native?: CakeSessionRuntimes["Service"],
  sessionDirectory = join(piAgentDirectory(), "sessions"),
  context?: {
    readonly target?: SessionRuntimeTarget;
    readonly directory?: SessionRuntimeQuery;
    readonly options?: WorkspacePiSessionPreviewOptions;
    readonly signal?: AbortSignal;
  },
) {
  const run = runInOperationWith(services);
  const targetFor = (binding: SessionBinding, workingDirectory: string) => ({
    ...context?.target,
    sessionId: binding.nativeRef,
    workingDirectory,
    sessionDirectory,
  });
  const history: IntegrationHistory = {
    async inspect(binding, workingDirectory) {
      const target = targetFor(binding, workingDirectory);
      const preview = native
        ? await run(native.inspect(target, context?.options), {
            signal: context?.signal,
          })
        : await loadWorkspacePiSessionPreview(
            workingDirectory,
            target.sessionId,
            sessionDirectory,
            target.direct,
            context?.options,
          );
      if (!preview) return undefined;
      return {
        streaming: false,
        messages: piMessages(preview.parts),
        model: preview.currentModel,
        parts: preview.parts,
        sessionFile: preview.sessionFile,
        ...(preview.usage ? { usage: preview.usage } : null),
        ...(preview.diagnostics ? { diagnostics: preview.diagnostics } : null),
        ...(preview.extensionUi ? { extensionUi: preview.extensionUi } : null),
        ...(preview.contextMetadata ? { contextMetadata: preview.contextMetadata } : null),
      };
    },
    async *discover(workingDirectory, options) {
      const query = {
        ...context?.directory,
        workingDirectory,
        sessionDirectory,
        excludedSessionIds: options?.exclude ?? [],
      };
      if (options?.identitiesOnly) {
        const ids: Stream.Stream<string, SessionFilesError | SessionRuntimeError> = native
          ? native.sessionIds(query)
          : streamWorkspaceSessionIds(workingDirectory, sessionDirectory, query);
        for await (const nativeRef of Stream.toAsyncIterableWith(ids, contextOfCall(services)))
          yield { nativeRef };
        return;
      }
      const sessions: Stream.Stream<PiSessionSummary, SessionFilesError | SessionRuntimeError> =
        native
          ? native.catalog(query)
          : streamWorkspaceSessions(workingDirectory, sessionDirectory, query);
      for await (const entry of Stream.toAsyncIterableWith(sessions, contextOfCall(services))) {
        yield {
          nativeRef: entry.id,
          title: entry.title,
          createdAt: entry.created,
          modifiedAt: entry.modified,
          messageCount: entry.messageCount,
          resolved: entry.resolved,
          ...(entry.sessionFile !== undefined ? { sessionFile: entry.sessionFile } : null),
          ...(entry.parentSessionId !== undefined
            ? { parentSessionId: entry.parentSessionId }
            : null),
          ...(entry.draft !== undefined ? { draft: entry.draft } : null),
          ...(entry.contextMetadata ? { contextMetadata: entry.contextMetadata } : null),
        };
      }
    },
    transcriptFile: ({ nativeRef }, workingDirectory) =>
      findSessionFile(workingDirectory, nativeRef, sessionDirectory, context?.target?.direct),
    async listMessages(binding, workingDirectory, query) {
      const target = targetFor(binding, workingDirectory);
      const input = Schema.decodeUnknownSync(listQuery)({ ...query, sessionId: target.sessionId });
      return piJson(await run(originals.list(target, input), { signal: context?.signal }));
    },
    async readMessage(binding, workingDirectory, query) {
      const target = targetFor(binding, workingDirectory);
      return piJson(
        await run(originals.read(target, Schema.decodeUnknownSync(readQuery)(query)), {
          signal: context?.signal,
        }),
      );
    },
    async fork(
      binding,
      workingDirectory,
      request: Parameters<NonNullable<IntegrationHistory["fork"]>>[2] & {
        readonly sessionDirectory?: string;
      },
    ) {
      const file = await findSessionFile(
        workingDirectory,
        binding.nativeRef,
        sessionDirectory,
        context?.target?.direct,
      );
      if (!file) throw new Error("Cake could not find the Project Session to fork");
      const fork = forkWorkspaceSession(
        file,
        workingDirectory,
        request.messageId,
        request.destinationWorkingDirectory,
        request.sessionDirectory ?? sessionDirectory,
        request.title,
        binding.nativeRef,
      );
      return {
        nativeRef: fork.sessionId,
        artifactPointers: fork.artifactPointers.map(piOptions),
      };
    },
  };
  return {
    ...history,
    identitiesAt(
      locations: ReadonlyArray<SessionIdentityLocation>,
      signal: AbortSignal,
    ): Promise<ReadonlyArray<ReadonlyArray<string>>> {
      return native
        ? run(native.sessionIdsAt(locations), { signal })
        : sessionFileIdsAt(
            locations.map(({ workingDirectory, sessionDirectory: root }) => ({
              workingDirectory,
              root,
            })),
            signal,
          );
    },
    forDirectory(directory: SessionRuntimeQuery): IntegrationHistory {
      return makePiHistory(services, native, directory.sessionDirectory, { directory });
    },
    forTarget(
      target: SessionRuntimeTarget,
      options?: WorkspacePiSessionPreviewOptions,
      signal?: AbortSignal,
    ): IntegrationHistory {
      return makePiHistory(services, native, target.sessionDirectory, { target, options, signal });
    },
  };
}
