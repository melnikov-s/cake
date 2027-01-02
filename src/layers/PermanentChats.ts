import { Effect, Equal, Hash, Layer, Option, RcMap, Schema, Scope, Stream } from "effect";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
} from "../contracts/cake-chats/cake-chat-identity";
import {
  chatMemoryBaseline,
  chatMemoryInstructions,
} from "../contracts/cake-chats/chat-memory-prompt";
import { ephemeralInstructionsGuidance } from "../contracts/cake-chats/ephemeral-instructions-prompt";
import type { ChatConfiguration } from "../contracts/conversations/session-contract";
import { composePresetPrompt } from "../contracts/model-presets/preset-context";
import { chatSourceLocation } from "../domain/cake-chats/cakeChatLocations";
import { baselineSubjects } from "../domain/cake-chats/chatMemory";
import { answerLookup, makeChatMemoryControl } from "../domain/cake-chats/chatMemoryControl";
import {
  refusedChatCommand,
  refusedChatCommandMessage,
} from "../domain/cake-chats/chatSessionPolicy";
import {
  chatScope,
  inspectChatMessages,
  page,
  type PermanentChat,
} from "../domain/cake-chats/chatTranscript";
import { makeEphemeralInstructionControl } from "../domain/cake-chats/ephemeralInstructions";
import { importDurableChat } from "../domain/cake-chats/importDurableChats";
import { latestMessages, VOICE_LATEST_MESSAGES_TOKENS } from "../domain/cake-chats/latestMessages";
import * as permanentChat from "../domain/cake-chats/permanentChat";
import { unseenResults, type HandledReply } from "../domain/cake-chats/unseenResults";
import { commandsBeforeSession } from "../domain/projects/promptCommands";
import type { IntegrationCapabilities, IntegrationHost } from "../integration-sdk";
import { cakeAgentDocumentationDirectory } from "../services/agent/runtime/cake-agent-documentation";
import { CakeOperationRegistry } from "../services/agent/runtime/cake-operation-registry";
import { readSkillFile } from "../services/agent/runtime/skill-file";
import {
  folderSkills,
  prepareAgentResources,
  skillIndex,
} from "../services/agent/runtime/agent-resources";
import { makeChangeSignal } from "../services/change-feeds/ChangeSignal";
import { runtimeError } from "../services/integrations/commands";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
  type CakeSessionRuntimeAcquireOptions,
  type SessionRuntimeError,
  type SessionRuntimeQuery,
} from "../services/integrations/CakeSessionRuntimes";
import { IntegrationRegistry } from "../services/integrations/IntegrationRegistry";
import { openIntegrationSession } from "../services/integrations/session";
import { CakeChatConfiguration } from "../services/cake-chats/CakeChatConfiguration";
import { ChatShells } from "../services/cake-chats/limitedShell";
import { DurableChatImports } from "../services/cake-chats/DurableChatImports";
import { PiAgentResources } from "../services/pi/PiAgentResources";
import { PiModels } from "../services/pi/PiModels";
import { temporaryAgents } from "./temporaryAgents";
import { coreChatOperations } from "../services/agent/runtime/core-chat-operations";
import { coordinatorSystemPrompt } from "../services/agent/runtime/coordinator-system-prompt";
import { voiceChatSystemPrompt } from "../services/agent/runtime/voice-chat-prompt";
import { ChatVoicePresence } from "../services/cake-chats/ChatVoicePresence";
import { voiceBriefing } from "../domain/cake-chats/chatVoice";
import { SessionFamilyStorage } from "../services/storage/SessionFamilyStorage";
import { SubagentStorage } from "../services/storage/SubagentStorage";
import { SessionCatalogChanges } from "../services/session-catalogs/SessionCatalogChanges";
import { ApplicationState } from "../services/storage/ApplicationState";
import { ChatMemoryStorage, type ChatScope } from "../services/storage/ChatMemoryStorage";
import { loadPresetContext } from "../services/storage/load-preset-context";
import { RuntimeRecoveryStorage } from "../services/storage/RuntimeRecoveryStorage";
import { SessionBindingStorage } from "../services/storage/SessionBindingStorage";
import { toJsonValue } from "../utils/to-json-value";
import { coordinatorCakeOperations } from "./AgentOperations";
import { nativeOnly, widgetTemplates } from "./IntegrationTools";
import { runInOperationWith } from "../utils/promise-operation";

/** The chat keeps the queue, so it works the same on every integration. */
const capabilities: IntegrationCapabilities = {
  steer: true,
  queue: true,
  attachments: true,
  configure: true,
  receipts: true,
  recover: true,
};

class ChatKey implements Equal.Equal {
  constructor(
    readonly address: string,
    readonly options: CakeSessionRuntimeAcquireOptions,
  ) {}
  [Equal.symbol](that: Equal.Equal): boolean {
    return that instanceof ChatKey && that.address === this.address;
  }
  [Hash.symbol]() {
    return Hash.string(this.address);
  }
}

const skillLines = (skills: Effect.Success<ReturnType<typeof loadSkills>>) =>
  skills.length
    ? [
        "<cake_skills>",
        "Before a task that one of these describes, read its file and follow it.",
        ...skills.map(({ name, description, path }) => `- ${name}: ${description} (${path})`),
        "</cake_skills>",
      ].join("\n")
    : "";
const loadSkills = (runtime: CakeSessionRuntimeAcquireOptions["runtime"]) =>
  Effect.tryPromise(async () => {
    const { skillDirectory } = await prepareAgentResources({
      ...runtime,
      isolatedSystemPrompt: "",
    });
    return skillDirectory ? skillIndex(skillDirectory, true) : [];
  });

/** What can change while a chat's session lives. A change reaches it with the next message. */
const guidanceNow = Effect.fn("PermanentChats.guidanceNow")(function* (
  { scope }: PermanentChat,
  { runtime }: CakeSessionRuntimeAcquireOptions,
  forVoice: boolean,
) {
  const project = forVoice ? runtime.voiceChatProject?.() : undefined;
  const personal = yield* Effect.tryPromise(async () => runtime.personalInstructions?.());
  return {
    "Shared chat instructions": runtime.cakeChatPreferences?.().instructions ?? "",
    "Personal instructions": personal ?? "",
    "Chat scope and project instructions": project
      ? [project.autoMerge, project.instructions].filter(Boolean).join("\n\n")
      : (runtime.cakeChatSystemPrompt?.(scope.sideChatId === undefined ? undefined : "side-chat", {
          fixed: true,
        }) ?? ""),
  };
});

const decodeAttachedText = Schema.decodeUnknownOption(
  Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String }),
);
/** Reads as the chat's agent may, so a new session gets nothing that `attachments.read` refuses. */
const readAttachedText =
  ({ attachmentReferenceControl }: CakeSessionRuntimeAcquireOptions["runtime"]) =>
  (reference: string) =>
    Effect.tryPromise(async (signal) =>
      attachmentReferenceControl?.read({ reference, limit: 48_000 }, signal),
    ).pipe(
      Effect.map((content) => Option.getOrUndefined(decodeAttachedText(content))?.text),
      Effect.catch((cause) =>
        Effect.logWarning("Could not read what a message replied to", cause).pipe(
          Effect.as(undefined),
        ),
      ),
    );

/**
 * Everything Cake tells a chat's session, composed once when the session starts. Pi and Claude
 * get the same text, and it never changes while the session lives.
 */
const composeInstructions = Effect.fn("PermanentChats.composeInstructions")(function* (
  { scope, address }: PermanentChat,
  { runtime }: CakeSessionRuntimeAcquireOptions,
  operations: CakeOperationRegistry,
  configuration: ChatConfiguration,
  unfinishedTurnIds: readonly string[],
  forVoice: boolean,
) {
  const sideChat = scope.sideChatId === undefined ? undefined : "side-chat";
  const [documentation, skills, preset, personal] = yield* Effect.all([
    Effect.tryPromise(() => cakeAgentDocumentationDirectory(runtime.agentDir)),
    loadSkills(runtime),
    Effect.tryPromise(() =>
      loadPresetContext(configuration.preset, runtime.modelPresets?.().presets),
    ),
    Effect.tryPromise(async () => runtime.personalInstructions?.()),
  ]);
  const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  const clock = { now, timeZone };
  const latest = yield* latestMessages({
    scope,
    clock,
    exceptTurnIds: unfinishedTurnIds,
    readAttachment: readAttachedText(runtime),
    ...(forVoice ? { tokens: VOICE_LATEST_MESSAGES_TOKENS } : null),
  });
  const baseline = chatMemoryBaseline({
    clock,
    ...(yield* baselineSubjects(scope)),
    ...(latest ? { latest } : null),
  });
  const preferences = runtime.cakeChatPreferences?.().instructions ?? "";
  const project = forVoice ? runtime.voiceChatProject?.() : undefined;
  if (project) {
    const spoken = [
      voiceChatSystemPrompt(project, documentation, operations),
      preferences && `<cake-chat-instructions>\n${preferences}\n</cake-chat-instructions>`,
      runtime.additionalSystemPrompt,
      personal,
      project.instructions,
      skillLines(skills),
      yield* voiceBriefing(address),
      baseline,
    ];
    return composePresetPrompt(spoken.filter(Boolean).join("\n\n"), preset);
  }
  const instructions = [
    coordinatorSystemPrompt(
      preferences,
      documentation,
      coreChatOperations(operations),
      address === CAKE_CHAT_SESSION_ID,
      !runtime.voiceChatProject || sideChat !== undefined,
    ),
    runtime.additionalSystemPrompt,
    personal,
    runtime.cakeChatSystemPrompt?.(sideChat, { fixed: true }),
    skillLines(skills),
    chatMemoryInstructions(scope.chatId === CAKE_CHAT_SESSION_ID ? "Cake Chat" : "Project Chat"),
    ephemeralInstructionsGuidance,
    baseline,
  ]
    .filter(Boolean)
    .join("\n\n");
  return composePresetPrompt(instructions, preset);
});

const refuse = (command: string) =>
  Effect.fail(runtimeError(command, new Error(refusedChatCommandMessage(command))));
const unavailable = () => Promise.reject(new Error("Unavailable outside a turn"));
const host: IntegrationHost = { resources: async () => ({ instructions: "" }) };

/**
 * Runs permanent chats and their side chats on ordinary sessions, under the chat's own ID.
 * Everything else goes to the ordinary sessions unchanged.
 */
export const PermanentChatsLive = Layer.effect(
  CakeSessionRuntimes,
  Effect.gen(function* () {
    const sessions = yield* CakeSessionRuntimes;
    const { location } = yield* CakeChatConfiguration;
    const { limit: limitShell } = yield* ChatShells;
    const memory = yield* ChatMemoryStorage;
    const recovery = yield* RuntimeRecoveryStorage;
    const bindings = yield* SessionBindingStorage;
    const application = yield* ApplicationState;
    const families = yield* SessionFamilyStorage;
    const catalogs = yield* SessionCatalogChanges;
    const workers = yield* SubagentStorage;
    const voice = yield* ChatVoicePresence;
    const imports = yield* DurableChatImports;
    const models = yield* PiModels;
    const resources = yield* PiAgentResources;
    const integrations = yield* IntegrationRegistry;
    const lifetime = yield* Scope.Scope;
    const work = yield* makeChangeSignal();
    // The chat has no session file and no native session, so there is nothing to bind.
    const storage: SessionBindingStorage["Service"] = {
      ...bindings,
      get: () => Effect.succeed(undefined),
      updateMetadata: () => Effect.void,
    };
    const provided = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(CakeSessionRuntimes, sessions),
        Effect.provideService(ChatMemoryStorage, memory),
        Effect.provideService(ApplicationState, application),
        Effect.provideService(SessionFamilyStorage, families),
        Effect.provideService(SubagentStorage, workers),
        Effect.provideService(SessionCatalogChanges, catalogs),
      );
    /** Nothing may open or read a chat before its old dialogue is there. */
    const imported = ({ chatId }: ChatScope) =>
      importDurableChat(location, chatId).pipe(
        provided,
        Effect.provideService(DurableChatImports, imports),
        Effect.provideService(PiModels, models),
      );
    const chatError = (operation: string) => (cause: unknown) => runtimeError(operation, cause);

    const open = Effect.fn("PermanentChats.open")(function* (
      { address, options: requested }: ChatKey,
      retain: () => Effect.Effect<unknown, SessionRuntimeError, Scope.Scope>,
    ) {
      const scope = chatScope(address);
      if (!scope) return yield* runtimeError("acquire", new Error("Not a permanent chat"));
      yield* imported(scope);
      const context = yield* Effect.context<never>();
      let running: Effect.Success<ReturnType<typeof permanentChat.open>> | undefined;
      const { agentControl, projectTodos } = requested.runtime;
      let openedTodoIds: readonly string[] = [];
      const reportOpenedTodos = () => {
        const now = running?.openedTodoIds() ?? [];
        if (now.join() === openedTodoIds.join()) return;
        openedTodoIds = now;
        work.notify();
      };
      const onCreatingTodo = (id: string) => {
        running?.onCreatingTodo(id);
        reportOpenedTodos();
      };
      const memoryOptions: Parameters<typeof makeChatMemoryControl>[0] = {
        scope,
        runAgent: temporaryAgents(models, requested.runtime, runInOperationWith(context)),
        ...(agentControl
          ? {
              startLookup: (lookup, model, signal, toolCallId) =>
                agentControl.lookUp(lookup, model, address, signal, `tool-${toolCallId}`),
            }
          : null),
        executingTurnIds: () => Effect.sync(() => running?.executing() ?? []),
        onCreatingTodo,
        onShown: (agents) => running?.onShown(agents),
        run: (effect, { signal }) => runInOperationWith(context)(provided(effect), { signal }),
      };
      const runtime: CakeSessionRuntimeAcquireOptions["runtime"] = {
        ...requested.runtime,
        ...(projectTodos
          ? {
              projectTodos: {
                ...projectTodos,
                async create(input, signal) {
                  const todo = await projectTodos.create(input, signal, onCreatingTodo);
                  running?.onTodoSaved(todo.id, input.needsAttention === true);
                  return todo;
                },
                async update(input, signal) {
                  const todo = await projectTodos.update(input, signal);
                  running?.onTodoSaved(todo.id, input.needsAttention === true);
                  return todo;
                },
                async updateMany(inputs, signal) {
                  const todos = await projectTodos.updateMany(inputs, signal);
                  for (const { id, needsAttention } of inputs)
                    running?.onTodoSaved(id, needsAttention === true);
                  return todos;
                },
              },
            }
          : null),
        chatMemory: {
          voiceTurn: () => running?.voice() === true,
          noResult: () => running?.onNoResult(),
          ...makeChatMemoryControl(memoryOptions),
        },
        ephemeralInstructions: makeEphemeralInstructionControl(scope, memoryOptions.run),
      };
      const options: CakeSessionRuntimeAcquireOptions = { ...requested, runtime };
      const chat: PermanentChat = {
        address,
        scope,
        workingDirectory: runtime.cwd,
        sessionDirectory: runtime.sessionDir,
      };
      const operations = coordinatorCakeOperations(runtime);
      const bridge: Parameters<typeof operations>[0] = {
        sessionId: address,
        resolveWidgetTemplate: widgetTemplates(
          () => folderSkills(runtime.cwd),
          runtime.compileArtifactBrowser,
        ),
        resolveModel: (selected, launch) => {
          if (!runtime.resolveModelSelection) throw new Error("Model selection is unavailable");
          return runtime.resolveModelSelection(selected, undefined, launch);
        },
        info: async () => ({ sessionId: address, kind: "cake-chat" }),
        usage: unavailable,
        contextStatus: unavailable,
        setModel: unavailable,
      };
      const definitions = operations(bridge);
      const registry = (integration: string | undefined) =>
        new CakeOperationRegistry(
          definitions.filter(
            ({ command }) => (integration ?? "pi") === "pi" || !nativeOnly.has(command),
          ),
          runtime.sessionReferences,
        );
      // Cake's MCP server has every operation, not only those offered to the chat's agent.
      const fullControl = new CakeOperationRegistry(
        operations(bridge, { fullControl: true }),
        runtime.sessionReferences,
      );
      if (options.onRelease)
        yield* Effect.addFinalizer(() => options.onRelease?.pipe(Effect.ignore) ?? Effect.void);
      if (options.onInitialize) yield* options.onInitialize;
      const chatLifetime = yield* Scope.Scope;
      let submit: CakeSessionHandle["submit"] | undefined;
      const askAboutUnseen = Effect.fn("PermanentChats.askAboutUnseen")(
        function* (reply: HandledReply) {
          const question = yield* unseenResults({ address, scope }, reply);
          if (!question || !submit) return;
          yield* submit({
            turnId: crypto.randomUUID(),
            // Like the report itself, it does not wait in a queue that the user paused.
            delivery: "prompt",
            text: question.text,
            attachments: [],
            markdown: false,
            automaticTitle: false,
            internal: { _tag: "UpdateBatch", notices: [], unseenAgents: question.agents },
          });
        },
        Effect.catch((cause) =>
          Effect.logError("Could not ask about reports that the user has not seen", cause),
        ),
      );
      const opened = yield* openIntegrationSession({
        options: {
          ...options,
          onTurnSettled: (event) => {
            const result = running?.takeResult(event.turnId) ?? event.result;
            return (
              options.onTurnSettled?.({ ...event, ...(result ? { result } : null) }) ?? Effect.void
            );
          },
        },
        integration: {
          id: "pi",
          name: "Permanent chat",
          capabilities,
          open: async ({ emit: report }) => {
            const emit: typeof report = (event) => {
              report(event);
              reportOpenedTodos();
            };
            running = await runInOperationWith(context)(
              permanentChat
                .open({
                  chat,
                  options,
                  emit,
                  onReplyEnded: askAboutUnseen,
                  limitShell,
                  readSkill: (path) =>
                    Effect.promise(() => readSkillFile(path, options.runtime.agentDir)),
                  commandsBeforeSession: (integration) =>
                    commandsBeforeSession(chat.workingDirectory, integration).pipe(
                      Effect.provideService(PiAgentResources, resources),
                      Effect.provideService(IntegrationRegistry, integrations),
                    ),
                  guidance: (forVoice) => guidanceNow(chat, options, forVoice),
                  ...(runtime.voiceChatProject && scope.sideChatId === undefined
                    ? { voice: { state: () => voice.state(address), changes: voice.changes } }
                    : null),
                  compose: (configuration, unfinishedTurnIds, forVoice) =>
                    provided(
                      composeInstructions(
                        chat,
                        options,
                        registry(configuration.integration),
                        configuration,
                        unfinishedTurnIds,
                        forVoice,
                      ),
                    ),
                })
                .pipe(provided, Effect.provideService(Scope.Scope, chatLifetime)),
            );
            return running.session;
          },
        },
        binding: { sessionId: address, integrationId: "pi", nativeRef: address },
        host,
        storage,
        recovery,
        cleanupScope: lifetime,
        onWorkChanged: work.notify,
        retain,
      });
      submit = opened.handle.submit;
      const active = running;
      if (!active) return yield* runtimeError("acquire", new Error("The chat did not open"));
      const current = <A>(
        operation: string,
        use: (handle: CakeSessionHandle) => Effect.Effect<A, SessionRuntimeError>,
      ) =>
        Effect.suspend(() => {
          const handle = active.current();
          return handle
            ? use(handle)
            : Effect.fail(runtimeError(operation, new Error("This chat has no messages yet")));
        });
      const invoke = (
        offered: CakeOperationRegistry,
        command: string,
        input: Parameters<CakeSessionHandle["callCakeTool"]>[1],
      ) =>
        Effect.tryPromise({
          try: (signal) => {
            const model = active.operationModel();
            return offered.invoke(
              { command, input },
              {
                signal,
                toolCallId: crypto.randomUUID(),
                withoutRow: true,
                runtime: { sessionId: address, ...(model ? { model } : null) },
              },
            );
          },
          catch: chatError("callCakeOperation"),
        });
      const handle: CakeSessionHandle = {
        ...opened.handle,
        sendStep: active.sendStep,
        applyConfiguration: (configuration) =>
          provided(active.configure(configuration)).pipe(Effect.mapError(chatError("configure"))),
        setModel: (provider, modelId) =>
          provided(active.chooseModel({ provider, modelId })).pipe(
            Effect.mapError(chatError("setModel")),
          ),
        workStoppedBy: active.workStoppedBy,
        setThinkingLevel: (thinkingLevel) =>
          provided(active.adjust({ thinkingLevel })).pipe(
            Effect.mapError(chatError("setThinkingLevel")),
          ),
        setFastMode: (fastMode) =>
          provided(active.adjust({ fastMode })).pipe(Effect.mapError(chatError("setFastMode"))),
        // A running reply keeps its model. The next message gets the new one.
        switchModel: (configuration) =>
          provided(active.configure(configuration)).pipe(
            Effect.mapError(chatError("switchModel")),
            Effect.as({
              operationId: crypto.randomUUID(),
              status: "changed" as const,
              stage: "complete" as const,
            }),
          ),
        inspectSession: (query) => {
          if (query.kind === "pending") return opened.handle.inspectSession(query);
          if (query.kind === "messages-list" || query.kind === "messages-read")
            return provided(inspectChatMessages(chat, query)).pipe(
              Effect.map(toJsonValue),
              Effect.mapError(chatError(query.kind)),
            );
          if (query.kind === "context-outline" && !active.current())
            return Effect.succeed({
              sources: [],
              unavailable: "This chat has no session yet. The next message starts one.",
            });
          return current("inspectSession", (session) => session.inspectSession(query));
        },
        callCakeOperation: (command, input) =>
          invoke(registry(undefined), command, input).pipe(
            Effect.map(({ json }) => toJsonValue(json)),
          ),
        callCakeTool: (command, input) => invoke(fullControl, command, input),
        lookUp: (lookup, model) =>
          Effect.tryPromise({
            try: (signal) => answerLookup(memoryOptions, lookup, model, signal),
            catch: chatError("lookUp"),
          }),
        compact: () => refuse("compact"),
        compactIfIdle: () => refuse("compact"),
        toolPrune: () => refuse("toolprune"),
        toolPruneIfIdle: () => refuse("toolprune"),
        queueCommand: (command) => refuse(refusedChatCommand(command) ?? command.slice(1)),
        executeCommand: (command, arguments_) =>
          refusedChatCommand(`/${command.replace(/^\//, "")}`)
            ? refuse(command.replace(/^\//, ""))
            : current("executeCommand", (session) => session.executeCommand(command, arguments_)),
        setPiSetting: (update) =>
          current("setPiSetting", (session) => session.setPiSetting(update)),
        setUserMessageMarkdown: (...args) =>
          current("setUserMessageMarkdown", (session) => session.setUserMessageMarkdown(...args)),
        reviewParentContext: () =>
          current("reviewParentContext", (session) => session.reviewParentContext()),
        dispatchExtensionCompanionAction: (...args) =>
          current("dispatchExtensionCompanionAction", (session) =>
            session.dispatchExtensionCompanionAction(...args),
          ),
        // The session keeps its prompt and tools, which its prompt cache depends on.
        reload: () => provided(active.refresh),
      };
      return { chat, options, opened, handle, active };
    });
    type OpenChat = Effect.Success<ReturnType<typeof open>>;

    const live = new Map<string, OpenChat>();
    const chats = yield* RcMap.make({
      lookup: Effect.fn("PermanentChats.lookup")(function* (key: ChatKey) {
        const opened = yield* open(key, () => lease(key));
        live.set(key.address, opened);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            live.delete(key.address);
            work.notify();
          }),
        );
        work.notify();
        return opened;
      }),
    });
    const lease = (key: ChatKey): Effect.Effect<OpenChat, SessionRuntimeError, Scope.Scope> =>
      RcMap.get(chats, key).pipe(
        Effect.tapError(() => RcMap.invalidate(chats, key)),
        Effect.mapError(chatError("acquire")),
      );
    /** The application keeps a main chat open, so that reports reach it when no window shows it. */
    const kept = new Set<string>();
    const acquire = Effect.fn("PermanentChats.acquire")(function* (
      address: string,
      options: CakeSessionRuntimeAcquireOptions,
    ) {
      const key = new ChatKey(address, options);
      const chat = yield* lease(key);
      yield* chat.opened.adopt().pipe(Effect.mapError(chatError("acquire")));
      if (isCakeChatSessionId(address) && !kept.has(address)) {
        kept.add(address);
        yield* lease(key).pipe(Effect.provideService(Scope.Scope, lifetime));
      }
      return chat.handle;
    });
    const acquireOpen = (operation: string, address: string) =>
      Effect.suspend(() => {
        const chat = live.get(address);
        return chat
          ? acquire(address, chat.options)
          : Effect.fail(
              runtimeError(operation, new Error(`Session ${address} has not been assembled`)),
            );
      });

    const entry = Effect.fn("PermanentChats.catalogEntry")(
      function* (address: string) {
        const scope = chatScope(address);
        if (!scope) return undefined;
        yield* imported(scope);
        const activity = yield* memory.activity(scope);
        if (!activity) return undefined;
        return {
          id: address,
          title: address,
          created: new Date(activity.firstMessageAt).toISOString(),
          modified: new Date(activity.lastMessageAt).toISOString(),
          messageCount: activity.messageCount,
          resolved: false,
        };
      },
      Effect.mapError(chatError("catalogEntry")),
    );
    const chatOf = (query: SessionRuntimeQuery) =>
      query.cakeChatSessionId !== undefined && chatScope(query.cakeChatSessionId)
        ? query.cakeChatSessionId
        : undefined;
    /** Reads the open chat when the Effect runs, so that a repeated one sees each change. */
    const onChat = <A, E, R>(
      address: string,
      chat: (open: OpenChat | undefined) => Effect.Effect<A, E, R>,
      ordinary: () => Effect.Effect<A, E, R>,
    ) => Effect.suspend(() => (chatScope(address) ? chat(live.get(address)) : ordinary()));

    return CakeSessionRuntimes.of({
      ...sessions,
      acquire: (options) => {
        const address = options.runtime.sessionId;
        return address !== undefined && chatScope(address)
          ? acquire(address, options)
          : sessions.acquire(options);
      },
      currentOptions: Effect.fn("PermanentChats.currentOptions")((sessionId, target) =>
        onChat(
          sessionId,
          (chat) =>
            chat
              ? Effect.succeed(chat.options)
              : Effect.fail(
                  runtimeError("currentOptions", new Error("This chat has not been assembled")),
                ),
          () =>
            sessions.currentOptions?.(sessionId, target) ??
            Effect.fail(runtimeError("currentOptions", new Error("Unavailable"))),
        ),
      ),
      acquireCurrent: (target) =>
        onChat(
          target.sessionId,
          () => acquireOpen("acquireCurrent", target.sessionId),
          () => sessions.acquireCurrent(target),
        ),
      acquireSession: (sessionId) =>
        onChat(
          sessionId,
          () => acquireOpen("acquireSession", sessionId),
          () => sessions.acquireSession(sessionId),
        ),
      hasCurrent: (target) =>
        onChat(
          target.sessionId,
          (chat) => Effect.succeed(chat !== undefined),
          () => sessions.hasCurrent(target),
        ),
      currentStatus: (target) =>
        onChat(
          target.sessionId,
          (chat) => Effect.succeed(chat?.opened.status()),
          () => sessions.currentStatus(target),
        ),
      currentTurnIds: (target) =>
        onChat(
          target.sessionId,
          (chat) => Effect.succeed<readonly string[]>(chat?.opened.active() ?? []),
          () => sessions.currentTurnIds(target),
        ),
      executingTurnIds: (target) =>
        onChat(
          target.sessionId,
          (chat) => Effect.succeed(chat?.active.executing() ?? []),
          () => sessions.executingTurnIds(target),
        ),
      turnSettlement: (target, turnId) =>
        onChat(
          target.sessionId,
          (chat) => Effect.succeed(chat?.opened.settlement(turnId) ?? ("unknown" as const)),
          () => sessions.turnSettlement(target, turnId),
        ),
      currentModifiedAt: (target) =>
        onChat(
          target.sessionId,
          () =>
            entry(target.sessionId).pipe(
              Effect.map((item) => item?.modified),
              Effect.orElseSucceed(() => undefined),
            ),
          () => sessions.currentModifiedAt(target),
        ),
      catalogEntry: (query, sessionId, files) =>
        onChat(
          sessionId,
          () => entry(sessionId),
          () => sessions.catalogEntry(query, sessionId, files),
        ),
      catalog: (query) => {
        const address = chatOf(query);
        return address === undefined
          ? sessions.catalog(query)
          : Stream.unwrap(
              entry(address).pipe(
                Effect.map((item) => (item ? Stream.succeed(item) : Stream.empty)),
              ),
            );
      },
      sessionIds: (query) => {
        const address = chatOf(query);
        return address === undefined
          ? sessions.sessionIds(query)
          : Stream.unwrap(
              entry(address).pipe(
                Effect.map((item) => (item ? Stream.succeed(item.id) : Stream.empty)),
              ),
            );
      },
      hasTranscript: (target) =>
        onChat(
          target.sessionId,
          () => entry(target.sessionId).pipe(Effect.map((item) => item !== undefined)),
          () => sessions.hasTranscript(target),
        ),
      inspect: Effect.fn("PermanentChats.inspect")((target, options) => {
        const { sessionId: address, workingDirectory, sessionDirectory } = target;
        const scope = chatScope(address);
        if (!scope) return sessions.inspect(target, options);
        return imported(scope).pipe(
          Effect.andThen(provided(page({ address, scope, workingDirectory, sessionDirectory }))),
          Effect.map(({ parts, cursor }) => ({
            sessionId: address,
            workspacePath: workingDirectory,
            sessionFile: "",
            parts: options?.includeParts === false ? [] : parts,
            ...(cursor === undefined ? null : { historyCursor: cursor }),
          })),
          Effect.mapError(chatError("inspect")),
        );
      }),
      // The chat has no context of its own, only that of the session it runs on now.
      contextMetadata: Effect.fn("PermanentChats.contextMetadata")((target, options) => {
        const scope = chatScope(target.sessionId);
        if (!scope) return sessions.contextMetadata(target, options);
        return Effect.gen(function* () {
          yield* imported(scope);
          const source = (yield* memory.sources(scope)).at(-1);
          const at =
            source &&
            (yield* chatSourceLocation(location, source).pipe(
              Effect.provideService(ApplicationState, application),
            ));
          return at && (yield* sessions.contextMetadata({ ...at, sessionId: source.sessionId }));
        }).pipe(Effect.mapError(chatError("contextMetadata")));
      }),
      liveSessions: Effect.fn("PermanentChats.liveSessions")(() =>
        sessions.liveSessions().pipe(
          Effect.map((items) => {
            const open = [...live.values()];
            return [
              // A chat's own session is not something the user opened.
              ...items.filter(
                ({ sessionId }) => !open.some(({ active }) => active.sourceIds.has(sessionId)),
              ),
              ...open.map(({ chat, options, opened, active }) => ({
                sessionId: chat.address,
                workingDirectory: chat.workingDirectory,
                ...(options.ownerSessionId === undefined
                  ? null
                  : { ownerSessionId: options.ownerSessionId }),
                ...opened.work(),
                openedTodoIds: active.openedTodoIds(),
              })),
            ];
          }),
        ),
      ),
      liveSessionChanges: () => Stream.merge(sessions.liveSessionChanges(), work.changes()),
    });
  }),
);
