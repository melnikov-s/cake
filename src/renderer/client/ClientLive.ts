import { createStore, mount } from "r-state-tree";
import { Cause, Effect, identity, Predicate, Schema, Stream, Tracer } from "effect";
import { RpcClient } from "effect/rpc";
import { ProjectSessionResolutionDomainFailure } from "../../contracts/project-sessions/project-session-resolution";
import {
  CakeIpcClient,
  type CakeIpcClientService,
  type CakeOperation,
} from "../../ipc/client/CakeIpcClient";
import { userActionHeader } from "../../ipc/protocol/user-action-header";
import { problemReports } from "../diagnostics/problem-reports";
import { newSpanId, resumeAction, startRequest } from "../diagnostics/user-actions";
import { makeClientCapabilities } from "./ClientCapabilities";
import { makeCommandGroup } from "./command-group";
import { isConnectionLoss, overConnection, ConnectionLostError } from "./command-connection";
import {
  makeMessageSenders,
  type MessageInputs,
  type MessageResults,
  type MessageFailure,
} from "./message-senders";
import type { MessageOperation, OutboxStorage } from "../persistence/outbox-storage";
import { saveTooLarge, StateSaveCommand } from "../../contracts/artifacts/large-state-saves";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import {
  MessageOutboxStore,
  type MessageAnswer,
  type OutgoingMessage,
} from "../stores/MessageOutboxStore";
import type { HostConnection } from "../stores/context/HostConnectionContext";
import type { Runtime } from "../runtime";
import { ClientError, type Client, type ClientCommandOptions } from "./Client";
import {
  linkedFileAddress,
  linkedFileScheme,
} from "../../contracts/filesystem/linked-file-address";
import { DictationError } from "../../contracts/dictation/dictation-data";
import type { MessageReport } from "../../contracts/diagnostics/message-report";
import { keepSharedRun } from "../../contracts/conversations/shared-run";
import type { Attachment } from "../../contracts/conversations/session-contract";
import type { EditorLease } from "../../contracts/vscode/editor-endpoint";
import { browserEditorOrigin } from "./browser-editor";
import type { BrowserFiles } from "./BrowserFiles";
import type { WidgetDownloads } from "./widget-downloads";
import { browserFileChunk } from "./BrowserFiles";
import type { BrowserMenuStore } from "../stores/BrowserMenuStore";
import { browserMenus } from "./BrowserMenus";
import { currentEditorTheme } from "../lib/resolved-color-theme";
import type { CatalogModel } from "../../contracts/models/catalog";

const modelOption = ({ supportedThinkingLevels, input, authTypes, ...model }: CatalogModel) => ({
  ...model,
  availableThinkingLevels: [...supportedThinkingLevels],
  input: [...input],
  authTypes: [...authTypes],
});

const isolatedEditorUrl = (lease: EditorLease): string => {
  if (
    !/^\/editor\/[1-9][0-9]*\/[a-f0-9]{64}\/$/.test(lease.endpoint) ||
    lease.endpoint.split("/")[3] !== lease.id
  )
    throw new Error("Invalid isolated editor lease endpoint");
  return `${browserEditorOrigin(new URL(window.location.href), lease)}${lease.endpoint}`;
};

/** More than the ID, trace and headers that a request has besides its input. */
const MESSAGE_FRAME_BYTES = 4_096;

const errorTag = (error: unknown): string | undefined => {
  if (!Predicate.isObject(error) || !("_tag" in error)) return undefined;
  return Predicate.isString(error._tag) ? error._tag : undefined;
};

const errorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message) return error.message;
  const tag = errorTag(error);
  return tag ? `Cake command failed (${tag})` : "Cake command failed";
};

const errorDetails = (error: unknown): string => {
  if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`;
  return errorTag(error) ?? "Unknown renderer command failure";
};

const clientError = (operation: string, error: unknown, signal?: AbortSignal): ClientError => {
  if (error instanceof ClientError) return error;
  const domainFailure = Schema.decodeUnknownResult(ProjectSessionResolutionDomainFailure)(error);
  if (domainFailure._tag === "Success")
    return new ClientError(
      "rejected",
      operation,
      domainFailure.success.message,
      errorDetails(error),
      {
        domainFailure: domainFailure.success,
      },
    );
  if (signal?.aborted)
    return new ClientError(
      "interrupted",
      operation,
      "The operation was cancelled",
      `Interrupted Client command: ${operation}`,
    );
  const dictation = Schema.decodeUnknownResult(DictationError)(error);
  if (dictation._tag === "Success")
    return new ClientError("rejected", operation, dictation.success.message, errorDetails(error), {
      dictationFailure: dictation.success,
    });
  const tag = errorTag(error);
  const kind = tag?.includes("RpcClient") ? "transport" : tag ? "rejected" : "unexpected";
  return new ClientError(kind, operation, errorMessage(error), errorDetails(error), {
    cause: error,
    ...(error instanceof Error ? keepSharedRun(error) : null),
  });
};

/** Builds the Promise command adapter over the window's single renderer runtime. */
export function makeClient(
  runtime: Pick<Runtime, "execute" | "observe">,
  host?:
    | {
        kind: "browser";
        connection: HostConnection;
        outboxStorage?: OutboxStorage;
        phoneDrafts?: Client["phoneDrafts"];
        widgetDownloads?: WidgetDownloads;
        /** The largest save in bytes. Cake ends the connection of a page that sends more. */
        saveLimit?: number;
        openExternalUrl(url: string): Promise<void>;
        files: BrowserFiles;
        menus: BrowserMenuStore;
        showNotification(
          input: Parameters<Client["electron"]["showNotification"]>[0],
        ): Promise<void>;
        setFullscreenSurfaceOpen(surfaceId: string, open: boolean): Promise<void>;
      }
    | {
        kind: "remote";
        connection: HostConnection;
      },
): Client {
  const withAttachments = Effect.fn("Client.withAttachments")(function* <Success, Failure>(
    client: CakeIpcClientService,
    attachments: ReadonlyArray<Attachment> | undefined,
    send: (attachments: ReadonlyArray<Attachment>) => Effect.Effect<Success, Failure>,
  ) {
    if ((host?.kind !== "remote" && host?.kind !== "browser") || !attachments?.length)
      return yield* send(attachments ?? []);
    const ids: string[] = [];
    const prepare = Effect.gen(function* () {
      const prepared: Attachment[] = [];
      // Only selected device files and image bytes cross this boundary. Source/browser
      // references retain their existing backend semantics and require no upload.
      for (const attachment of attachments) {
        if (attachment.kind !== "file" && attachment.kind !== "image") {
          prepared.push(attachment);
          continue;
        }
        const image = attachment.kind === "image";
        const size = image
          ? Math.floor((attachment.data.length * 3) / 4) -
            (attachment.data.endsWith("==") ? 2 : attachment.data.endsWith("=") ? 1 : 0)
          : host.kind === "browser"
            ? host.files.get(attachment.path).size
            : (yield* client.filesystem["read-selected-file"]({
                path: attachment.path,
                offset: 0,
              })).size;
        const { id } = yield* client.attachmentUploads.open(
          image
            ? { kind: "image", name: attachment.name, size, mimeType: attachment.mimeType }
            : { kind: "file", name: attachment.name, size },
        );
        ids.push(id);
        if (image) {
          for (let offset = 0; offset < size;) {
            const data = attachment.data.slice((offset / 3) * 4, (offset / 3) * 4 + 262_144);
            yield* client.attachmentUploads.chunk({ id, offset, data });
            offset +=
              Math.floor((data.length * 3) / 4) -
              (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
          }
        } else {
          for (let offset = 0; offset < size;) {
            const { data, size: currentSize } =
              host.kind === "browser"
                ? {
                    data: yield* Effect.promise(() =>
                      browserFileChunk(host.files.get(attachment.path), offset),
                    ),
                    size: host.files.get(attachment.path).size,
                  }
                : yield* client.filesystem["read-selected-file"]({
                    path: attachment.path,
                    offset,
                  });
            if (currentSize !== size) throw new Error("Selected file changed during transfer");
            yield* client.attachmentUploads.chunk({ id, offset, data });
            offset +=
              Math.floor((data.length * 3) / 4) -
              (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
          }
        }
        const { reference } = yield* client.attachmentUploads.finish({ id });
        prepared.push(
          image
            ? {
                kind: "image",
                name: attachment.name,
                mimeType: attachment.mimeType,
                data: reference,
              }
            : { kind: "file", name: attachment.name, path: reference },
        );
      }
      return prepared;
    });
    const prepared = yield* prepare.pipe(
      Effect.onError(() =>
        Effect.forEach(ids, (id) => client.attachmentUploads.discard({ id }).pipe(Effect.ignore), {
          discard: true,
        }),
      ),
    );
    // Uploads of a connection that ends before the turn is admitted expire on the server.
    return yield* send(prepared);
  });

  const withClient = <Success, Failure>(
    operation: (client: CakeIpcClientService) => Effect.Effect<Success, Failure>,
  ): Effect.Effect<Success, Failure, CakeIpcClient> => Effect.flatMap(CakeIpcClient, operation);

  const request = <Success, Failure>(
    operation: CakeOperation,
    effect: Effect.Effect<Success, Failure, CakeIpcClient>,
    options?: ClientCommandOptions,
  ): Promise<Success> => {
    const native =
      /^(speechOutput|dictation|desktopHost|windowState|electron)\./.test(operation) ||
      operation === "filesystem.choose-attachments" ||
      (operation.startsWith("browser.") && operation !== "browser.acquire-browser-preview");
    if (
      host?.kind === "browser" &&
      (/^(speechOutput|dictation|desktopHost|backendConnection|desktopSharing|electron|windowState|browser)\./.test(
        operation,
      ) ||
        operation === "filesystem.choose-attachments" ||
        operation === "filesystem.read-selected-file" ||
        operation === "widgets.capture-native-widget" ||
        /^(models|sessionChats)\.(login|logout)$/.test(operation))
    )
      return Promise.reject(
        new ClientError(
          "unsupported",
          operation,
          "This operation is unavailable in this browser",
          operation,
        ),
      );
    if (host?.kind === "remote" && operation.startsWith("desktopSharing."))
      return Promise.reject(
        new ClientError(
          "unsupported",
          operation,
          "This integration is not available with a remote backend yet",
          operation,
        ),
      );
    const attempt = () =>
      runtime.execute(effect, options?.signal).catch((error: unknown) => {
        throw isConnectionLoss(error)
          ? new ConnectionLostError(operation, error)
          : clientError(operation, error, options?.signal);
      });
    // `backendConnection.connect` is what makes a remote window connected.
    if (!host || native || operation === "backendConnection.connect") return attempt();
    return overConnection(host.connection, operation, attempt, options?.signal);
  };
  /**
   * Every request carries the user action it belongs to, and says so when it fails. With
   * `sentAgain`, a lost connection is no failure, because the outbox repeats the request.
   */
  const recorded = <Success, Failure>(
    operation: CakeOperation,
    effect: Effect.Effect<Success, Failure, CakeIpcClient>,
    execute: (effect: Effect.Effect<Success, Failure, CakeIpcClient>) => Promise<Success>,
    sentAgain = false,
  ): Promise<Success> => {
    const action = startRequest(operation);
    const traced = effect.pipe(
      Effect.withParentSpan(
        Tracer.externalSpan({ traceId: action.trace, spanId: newSpanId(), sampled: true }),
      ),
      action.label ? RpcClient.withHeaders({ [userActionHeader]: action.label }) : identity,
    );
    return execute(traced).then(
      (success) => {
        resumeAction(action);
        return success;
      },
      (failure: ClientError) => {
        resumeAction(action);
        const repeated = sentAgain && failure instanceof ConnectionLostError;
        if (failure.kind !== "interrupted" && failure.kind !== "unsupported" && !repeated)
          problemReports.report(
            failure,
            { kind: "request", request: operation, failure: failure.kind },
            action,
          );
        throw failure;
      },
    );
  };
  const run = <Success, Failure>(
    operation: CakeOperation,
    effect: Effect.Effect<Success, Failure, CakeIpcClient>,
    options?: ClientCommandOptions,
  ): Promise<Success> =>
    recorded(operation, effect, (traced) => request(operation, traced, options));
  problemReports.connect((report) => {
    if (host && !host.connection.connected) return Promise.resolve(false);
    return runtime.execute(withClient((client) => client.application.reportProblem(report))).then(
      () => true,
      // Only a lost connection is worth another try.
      (error: unknown) => errorTag(error) !== "RpcClientError",
    );
  });
  const execute = <Success, Failure>(
    operation: CakeOperation,
    command: (client: CakeIpcClientService) => Effect.Effect<Success, Failure>,
    options?: ClientCommandOptions,
  ) => run(operation, withClient(command), options);
  const commands = <Group extends keyof CakeIpcClientService>(group: Group) =>
    makeCommandGroup(group, execute);
  const senders = makeMessageSenders(withClient, withAttachments);
  /** Runs a request of the outbox, which repeats it itself when it was not answered. */
  const repeatable = <Success, Failure>(
    operation: CakeOperation,
    effect: Effect.Effect<Success, Failure, CakeIpcClient>,
  ) =>
    recorded(
      operation,
      effect,
      (traced) =>
        runtime
          .execute(
            traced.pipe(
              // The server stopped before it answered, for example to restart.
              Effect.catchCauseIf(Cause.hasInterruptsOnly, () =>
                Effect.fail(new ConnectionLostError(operation, "Interrupted by the server")),
              ),
            ),
          )
          .catch((error: unknown) => {
            throw isConnectionLoss(error)
              ? new ConnectionLostError(operation, error)
              : clientError(operation, error);
          }),
      true,
    );
  /** Only for Cake's log. It waits for a connection, because a lost one is what it is about. */
  const reportMessage = async (report: MessageReport) => {
    for (let attempt = 0; host && attempt < 5; attempt += 1) {
      try {
        await host.connection.whenConnected();
        return await runtime.execute(
          withClient((client) => client.application.reportMessage(report)),
        );
      } catch (error) {
        if (!isConnectionLoss(error)) return;
      }
    }
  };
  const outbox =
    host &&
    mount(
      createStore(MessageOutboxStore, {
        connection: host.connection,
        ...(host.kind === "browser" && host.outboxStorage ? { storage: host.outboxStorage } : null),
        send: (id, { operation, input }) => {
          // SAFETY: `sender` below pairs each operation with its own input.
          const send = senders[operation] as (
            input: OutgoingMessage["input"],
          ) => Effect.Effect<MessageAnswer, MessageFailure, CakeIpcClient>;
          return repeatable(operation, send({ ...input, clientId: id }));
        },
        check: (sessionId, messageId) =>
          repeatable(
            "sessionChats.checkMessage",
            withClient((client) => client.sessionChats.checkMessage({ sessionId, messageId })),
          ),
        withdraw: (sessionId, messageId) =>
          repeatable(
            "sessionChats.withdrawMessage",
            withClient((client) => client.sessionChats.withdrawMessage({ sessionId, messageId })),
          ),
        connectionLost: isConnectionLoss,
        report: (report) => void reportMessage(report),
      }),
    );
  /** One sender for every way a person's message can reach a chat. */
  const sender =
    <Operation extends MessageOperation>(operation: Operation) =>
    (
      input: MessageInputs[Operation],
      options?: ClientCommandOptions,
    ): Promise<MessageResults[Operation]> => {
      if (!outbox) return run(operation, senders[operation](input), options);
      const target: { readonly sessionId?: string; readonly parentSessionId?: string } = input;
      const sessionId = target.sessionId ?? target.parentSessionId ?? CAKE_CHAT_SESSION_ID;
      // SAFETY: the outbox returns what this operation's own sender answered.
      return outbox.deliver({ operation, sessionId, input }, options?.signal) as Promise<
        MessageResults[Operation]
      >;
    };
  const capabilities = makeClientCapabilities(execute);
  if (host?.kind === "browser") {
    // Only a validated path on the separately bound editor port may become a frame URL.
    // Do not fall back to the application origin or expose the desktop view bridge.
    capabilities.vscode.open = async (workingDirectory, options) => {
      const lease = await run(
        "vscode.acquire",
        withClient((client) =>
          client.vscode.acquire({
            requestId: crypto.randomUUID(),
            workspacePath: workingDirectory,
            theme: currentEditorTheme(),
          }),
        ),
        options,
      );
      try {
        return { id: lease.id, endpoint: isolatedEditorUrl(lease) };
      } catch (error) {
        await run(
          "vscode.release",
          withClient((client) => client.vscode.release(lease.id)),
        ).catch(() => undefined);
        throw new ClientError("rejected", "vscode.open", errorMessage(error), errorDetails(error));
      }
    };
    capabilities.vscode.install = () =>
      Promise.reject(
        new ClientError(
          "unsupported",
          "vscode.install",
          "Install code-server on the backend",
          "Browser installation unavailable",
        ),
      );
    capabilities.vscode.updateBounds = async () => undefined;
    const { artifacts } = capabilities;
    const { stateReplace, stateUpdate, cakeCall } = artifacts;
    type SaveInput = Parameters<typeof stateReplace | typeof stateUpdate | typeof cakeCall>[0];
    const limitSave = (operation: CakeOperation, input: SaveInput) => {
      if (host.saveLimit === undefined) return;
      const size = new TextEncoder().encode(JSON.stringify(input)).byteLength + MESSAGE_FRAME_BYTES;
      if (size <= host.saveLimit) return;
      const message = saveTooLarge(size, host.saveLimit);
      throw new ClientError("rejected", operation, message, message);
    };
    artifacts.stateReplace = async (input, options) => {
      limitSave("artifacts.stateReplace", input);
      return stateReplace(input, options);
    };
    artifacts.stateUpdate = async (input, options) => {
      limitSave("artifacts.stateUpdate", input);
      return stateUpdate(input, options);
    };
    artifacts.cakeCall = async (input, options) => {
      if (Schema.is(StateSaveCommand)(input.command)) limitSave("artifacts.cakeCall", input);
      return cakeCall(input, options);
    };
    capabilities.electron.openExternalUrl = (url) => host.openExternalUrl(url);
    capabilities.electron.showNotification = (input) => host.showNotification(input);
    capabilities.filesystem.chooseAttachments = () => host.files.choose();
    Object.assign(capabilities.electron, browserMenus(host.menus));
    capabilities.electron.setFullscreenSurfaceOpen = (surfaceId, open) =>
      host.setFullscreenSurfaceOpen(surfaceId, open);
  }

  if (host?.kind === "remote") {
    const open = capabilities.electron.openExternalUrl;
    capabilities.electron.openExternalUrl = (url, options) => {
      if (!/^https?:\/\//i.test(url) && !/^mailto:/i.test(url))
        return Promise.reject(
          new ClientError(
            "unsupported",
            "electron.openExternalUrl",
            "Remote files and custom-protocol links cannot be opened on this device",
            "Remote path blocked",
          ),
        );
      return open(url, options);
    };
    capabilities.electron.chooseProject = () =>
      Promise.reject(
        new ClientError(
          "unsupported",
          "electron.chooseProject",
          "Register remote projects on the server",
          "Local folder selection cannot select server paths",
        ),
      );
  }
  const linkedFile = (
    token: string,
    action: "open" | "show-in-finder" | "download",
    options?: ClientCommandOptions,
  ) =>
    run(
      "electron.open-linked-file",
      withClient((client) => client.electron["open-linked-file"]({ token, action })),
      options,
    );
  return {
    outbox,
    linkedFiles: {
      local: host === undefined,
      address: (token) =>
        linkedFileAddress(host?.kind === "browser" ? "" : `${linkedFileScheme}://file`, token),
      open: async (token, options) => {
        const { shownIn } = await linkedFile(token, "open", options);
        return shownIn === "finder" ? "finder" : "app";
      },
      showInFinder: async (token, options) => {
        await linkedFile(token, "show-in-finder", options);
      },
      download: async (token, options) => {
        if (host?.kind !== "browser") {
          await linkedFile(token, "download", options);
          return;
        }
        const anchor = document.createElement("a");
        anchor.href = linkedFileAddress("", token, true);
        anchor.download = "";
        anchor.click();
      },
    },
    phoneDrafts: host?.kind === "browser" ? host.phoneDrafts : undefined,
    widgetDownloads: host?.kind === "browser" ? host.widgetDownloads : undefined,
    speechOutput: {
      ...commands("speechOutput"),
      synthesize: (request, consume, options) =>
        run(
          "speechOutput.synthesize",
          withClient((client) =>
            client.speechOutput.synthesize(request).pipe(
              // Playback holds audio back for seconds. All replies share one reader, which would
              // wait with it once the stream's own small buffer is full.
              Stream.buffer({ capacity: "unbounded" }),
              // The caller's own code. Its failure goes back to the caller unchanged.
              Stream.runForEach((audio) => Effect.promise(() => consume(audio))),
            ),
          ),
          options,
        ),
    },
    dictation: commands("dictation"),
    recordedDictation: commands("recordedDictation"),
    voiceMode: {
      ...commands("voiceMode"),
      async speak(text, consume, options) {
        const id = crypto.randomUUID();
        let from = 0;
        for (;;) {
          if (host) await host.connection.whenConnected(options?.signal);
          try {
            return await run(
              "voiceMode.speak",
              withClient((client) =>
                client.voiceMode.speak({ id, text, from }).pipe(
                  Stream.buffer({ capacity: "unbounded" }),
                  Stream.runForEach((audio) =>
                    Effect.promise(() => {
                      from += 1;
                      return consume(audio);
                    }),
                  ),
                ),
              ),
              options,
            );
          } catch (error) {
            if (!(error instanceof ConnectionLostError)) throw error;
          }
        }
      },
      hold: (hold, over) =>
        runtime.observe(
          (client) => client.voiceMode.hold(hold),
          over,
          // It holds on again by itself.
          { reportFailure: () => undefined },
        ),
    },
    desktopHost: commands("desktopHost"),
    backendConnection: commands("backendConnection"),
    desktopSharing: commands("desktopSharing"),
    settingsHelper: commands("settingsHelper"),
    signedInBrowsers: commands("signedInBrowsers"),
    application: commands("application"),
    widgetUpdates: {
      events: (input, consume, failure) =>
        runtime.observe((client) => client.artifacts.observeWidgetEvents(input), consume, {
          reportFailure: failure,
        }),
      poll: (input, consume, failure) =>
        runtime.observe((client) => client.artifacts.observeWidgetPoll(input), consume, {
          reportFailure: failure,
        }),
    },
    windowState: commands("windowState"),
    integrationPlugins: commands("integrationPlugins"),
    nonChatModels: commands("nonChatModels"),
    planUsage: commands("planUsage"),
    tokenUsage: commands("tokenUsage"),
    models: {
      ...commands("models"),
      coordinatorList: (options) =>
        run(
          "models.coordinatorList",
          withClient((client) =>
            client.models
              .coordinatorList()
              .pipe(Effect.map(({ models }) => models.map(modelOption))),
          ),
          options,
        ),
      list: (options) =>
        run(
          "models.list",
          withClient((client) =>
            client.models.list().pipe(
              Effect.map(({ models, integrations }) => {
                options?.onIntegrations?.(integrations);
                return models.map(modelOption);
              }),
            ),
          ),
          options,
        ),
    },
    mcpSettings: commands("mcpSettings"),
    widgetPackages: commands("widgetPackages"),
    piSettings: commands("piSettings"),
    modelPresets: commands("modelPresets"),
    scheduledMessages: commands("scheduledMessages"),
    automations: {
      ...commands("automations"),
      create: (input, options) =>
        run(
          "automations.create",
          withClient((client) =>
            withAttachments(client, input.definition.task.attachments, (attachments) =>
              client.automations.create({
                ...input,
                definition: {
                  ...input.definition,
                  task: { ...input.definition.task, attachments },
                },
              }),
            ),
          ),
          options,
        ),
      update: (input, options) =>
        run(
          "automations.update",
          withClient((client) =>
            withAttachments(client, input.definition.task.attachments, (attachments) =>
              client.automations.update({
                ...input,
                definition: {
                  ...input.definition,
                  task: { ...input.definition.task, attachments },
                },
              }),
            ),
          ),
          options,
        ),
    },
    projectWorkflow: commands("projectWorkflow"),
    projectTodos: commands("projectTodos"),
    projectSessions: {
      ...commands("projectSessions"),
      start: sender("projectSessions.start"),
    },
    sessionChats: {
      ...commands("sessionChats"),
      prompt: sender("sessionChats.prompt"),
      steer: sender("sessionChats.steer"),
      followUp: sender("sessionChats.followUp"),
      editMessage: sender("sessionChats.editMessage"),
    },
    cakeChats: {
      ...commands("cakeChats"),
      start: sender("cakeChats.start"),
      startSideChat: sender("cakeChats.startSideChat"),
    },
    discussionSessions: {
      ...commands("discussionSessions"),
      start: sender("discussionSessions.start"),
    },
    subagents: commands("subagents"),
    ...capabilities,
    foundation: commands("foundation"),
  };
}
