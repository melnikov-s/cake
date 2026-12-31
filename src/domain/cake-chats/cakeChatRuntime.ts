import { sessionReference } from "../../contracts/project-sessions/session-reference";
import { requestsCheck } from "../../contracts/triggers/agent-triggers";
import { commandDirectory, type TriggerServices } from "../triggers/agentConditions";
import type { AutomationNotes } from "../../services/storage/AutomationNotes";
import { personalInstructions } from "../../contracts/application/personal-instructions";
import { AgentContextFork } from "../../contracts/cake-chats/agent-context-fork";
import { cakeChatControlTools } from "../../contracts/application/window-control-definitions";
import { fork as forkAgentContext } from "../subagents/agentContextFork";
import type { DiscussionTitleRequests } from "../../services/discussion-sessions/DiscussionTitleRequests";
import { messageReference } from "../../contracts/conversations/message-reference";
import { globalArtifactOperationContracts } from "../../contracts/artifacts/global-artifact-control";
import type { invokeGlobalArtifactCommand } from "../artifacts/globalArtifacts";
import { AutomationEvents } from "../../services/automations/AutomationEvents";
import { automationToolDescriptions } from "../../contracts/automations/agent-automations";
import { publishChat as publishChatAutomationEvent } from "../automations/automationSourceEvents";
import { parseScheduledMessage } from "../../contracts/conversations/scheduled-message-envelope";
import { cakeChatBuiltinSlashCommands } from "../../contracts/conversations/session-contract";
import { agentSettingsOperations } from "../../contracts/application/agent-settings-schema";
import { makeVscodeControl } from "../../services/pi/VscodeControlAdapter";
import { VsCodeServer } from "../../services/vscode/VsCodeServer";
import { cakeRpcPayloadSchemas } from "../../contracts/application/cake-rpc-contract";
import type { JsonObject, JsonValue } from "../../contracts/serialization/json-contract";
import type { BrowserControl } from "../../contracts/browser/browser-agent-control";
import { Context, Effect, Option, Schema, type FileSystem, type Path } from "effect";
import type { HttpClient } from "effect/http";
import type { ChildProcessSpawner } from "effect/process";
import * as backendAgentControl from "../application/agentControl";
import { validateMessageReferenceControl } from "../conversations/messageReferenceForwarding";
import { grantMessageAttachments } from "../conversations/messageReferenceAccess";
import * as messageReferences from "../conversations/messageReferences";
import * as sessionTranscripts from "../conversations/sessionTranscripts";
import { messageNavigationTarget } from "../../contracts/conversations/message-reference";
import { makeAttachmentReferenceControl } from "../conversations/attachmentReferences";
import * as projectSessionCreation from "../project-sessions/projectSessionCreation";
import * as agentIds from "../project-sessions/agentIds";
import * as sessionReferences from "../project-sessions/sessionReferences";
import { projectChatSessionId } from "./cakeChatLocations";
import { WorktreeLandingError } from "../../contracts/worktrees/worktree-landing-data";
import { AgentControlError } from "../application/agentSettings";
import { widgetHostError } from "../widgets/widgetHostError";
import { projectChatAutoMergePrompt } from "../worktrees/autoMergeHandoff";
import * as projects from "../projects/projects";
import * as projectTodoAssociations from "../projects/projectTodoAssociations";
import * as projectTodos from "../projects/projectTodos";
import {
  composerRecommendation,
  discussed,
  recommend,
} from "../projects/projectTodoRecommendation";
import {
  CAKE_CHAT_TODO_SCOPE,
  emptyProjectTodos,
  projectTodoBaseline,
  projectTodoGuidance,
} from "../../contracts/projects/project-todos";
import { projectTodoReceipt } from "../../contracts/projects/project-todo-context";
import { splitSessionDigestReminder } from "../../contracts/cake-chats/session-digest-reminder";
import * as projectChatInstructions from "../projects/projectChatInstructions";
import { AgentProjectSessionCreate } from "../../contracts/project-sessions/session-reporting";
import type {
  ProjectSettingsGetInput,
  ProjectSettingsUpdateInput,
} from "../../contracts/projects/project-settings-schema";
import { inputRefsSchema } from "../../contracts/conversations/task-input";
import { toJsonValue } from "../../utils/to-json-value";
import { chatMemoryCommands } from "./cake-chat-memory-operations";
import { ephemeralInstructionCommands } from "./ephemeral-instruction-operations";
import * as sharedTodos from "./sharedTodoConversation";
import { makeSubagentProjectReads } from "./subagentProjectReads";
import { forwardTaskInputControl } from "./taskInputControls";
import { ProjectError } from "../../contracts/projects/project-error";
import { snapshotPromptFiles } from "../../services/filesystem/prompt-files";
import { RuntimeRecoveryStorage } from "../../services/storage/RuntimeRecoveryStorage";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import type { ChatConfiguration } from "../../contracts/conversations/session-contract";
import { handoff } from "../project-sessions/sessionHandoff";
import { findLocation } from "../project-sessions/projectSessionMetadata";
import { ProjectSessionError } from "../../contracts/project-sessions/project-session-data";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import { cakeModelCatalog, resolveCakeModelSelection } from "../model-presets/cake-model-selection";
import { makeIntegrationModelControl } from "../model-presets/integration-model-control";
import {
  getCakeChatInstructions,
  updateCakeChatInstructions,
  setSessionFastMode,
} from "../application/application";
import type { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import {
  ProjectSessionRuntimeHost,
  type ProjectSessionRuntimeIntegrations,
} from "../../services/pi/ProjectSessionRuntimeHost";
import { defaultCakeChatPreferences } from "../../contracts/cake-chats/cake-chat-preferences";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import type { CakeChatTarget } from "../../contracts/cake-chats/cake-chat-data";
import {
  CakeChatConfiguration,
  type CakeChatRuntimeConfiguration,
} from "../../services/cake-chats/CakeChatConfiguration";
import { MergeQueueStorage } from "../../services/storage/MergeQueueStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { SessionCoordination } from "../../services/session-catalogs/SessionCoordination";
import * as sessionFamilyAdmission from "../session-families/sessionFamilyAdmission";
import { implicitTurnResultFor } from "../../contracts/pi/turn-result-data";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { makeSubagentControl, makeSubagentParent } from "../subagents/subagentControl";
import { jsonObjectSchema } from "../../contracts/serialization/json-contract";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import type { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import type { RendererRequestCoordinatorError } from "../../services/renderer-requests/RendererRequestError";
import { RendererRequestCoordinator as RendererRequests } from "../../services/renderer-requests/RendererRequestCoordinator";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import { SubagentStorage } from "../../services/storage/SubagentStorage";
import { SubagentCoordinator } from "../../services/subagents/SubagentCoordinator";
import type { SubagentEnvironment } from "../../services/subagents/SubagentEnvironment";
import { ProjectTodoReports } from "../../services/projects/ProjectTodoReports";
import { browserHomeUrl } from "../../contracts/browser/browser-address";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import type { ModelPresetPrompts } from "../../services/storage/ModelPresetPrompts";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import type { WidgetTemplateLibrary } from "../../contracts/widgets/widget-template-library";
import type { CakeSessionRuntimeAcquireOptions } from "../../services/integrations/CakeSessionRuntimes";
import type { PlanUsages } from "../../services/integrations/PlanUsages";
import { TokenUsages } from "../../services/integrations/TokenUsages";
import type { GeneratedImages } from "../../services/filesystem/GeneratedImages";
import { generateImage } from "../images/generateImage";
import type { PiModels } from "../../services/pi/PiModels";
import { makePiCallbackExecutor } from "../../services/pi/PiCallbackAdapter";
import * as mergeQueue from "../worktrees/mergeQueue";
import { makeMergeQueueControl } from "../worktrees/mergeManager";
import { mergeNow } from "../worktrees/mergeQueueDecisions";
import * as worktreeMerges from "../worktrees/worktreeMerges";
import { WorktreeLandingCoordinator } from "../../services/worktrees/WorktreeLandingCoordinator";
import { WorktreeLandingAgent } from "../../services/worktrees/WorktreeLandingAgent";
import { themeOperationDefinitions } from "../../contracts/themes/theme-operations";
import { WorktreeLandingCompletion } from "../../services/worktrees/WorktreeLandingCompletion";

import { ArtifactStorage } from "../../services/storage/ArtifactStorage";
import { ArtifactProjection } from "../../services/artifacts/ArtifactProjection";
import { ClientEvents } from "../../services/clients/ClientEvents";
import * as agentArtifactAccess from "../artifacts/agentArtifactAccess";
import * as artifactWorkflows from "../artifacts/artifactWorkflows";
import { artifactRevisionToRecord } from "../../contracts/artifacts/artifact-lineage";
import { readPlanUsages } from "../model-preferences/plan-usage";
import * as artifactState from "../artifacts/artifactState";
import {
  ArtifactLineageId,
  ArtifactRevisionNumber,
} from "../../contracts/artifacts/artifact-lineage";

const SHARED_VSCODE_OPERATIONS = [
  "vscode.enter",
  "vscode.open",
  "vscode.script.run",
  "vscode.selections.add",
  "vscode.selections.set",
  "vscode.selections.list",
  "vscode.selections.remove",
  "vscode.selections.clear",
] as const;

const CAKE_CHAT_OPERATIONS = [
  ...globalArtifactOperationContracts.map((operation) => operation.command),
  "artifacts.list",
  "artifacts.search",
  "artifacts.resolve-reference",
  "artifacts.history",
  ...automationToolDescriptions.map((description) => description.command),
  ...Object.keys(themeOperationDefinitions),
  "html.present",
  "widgets.present",
  "widgets.instantiate",
  "widgets.update-from-template",
  "widgets.templates.list",
  "widgets.templates.read",
  "widgets.templates.save",
  "widgets.templates.restore",
  "widgets.templates.remove",
  "widgets.attach",
  "widgets.detach",
  "widgets.attachments",
  "artifacts.link",
  "artifacts.present",
  "artifacts.guide",
  "artifacts.state.read",
  "artifacts.state.replace",
  "artifacts.state.update",
  "artifacts.replace",
  "artifacts.selection.capture",
  "artifacts.source",
  "artifacts.capture",
  "artifacts.open-window",
  "browser.enter",
  "browser.cdp",
  "browser.events",
  ...SHARED_VSCODE_OPERATIONS,
  "attachments.list",
  "attachments.read",
  "messages.list",
  "messages.read",
  "messages.open",
  "messages.present",
  "messages.show-result",
  "app.state",
  "app.user-selection",
  "settings.cake-chat.get",
  "settings.cake-chat.update",
  "settings.project-chat.get",
  "settings.project-chat.update",
  // Every user setting the Settings UI offers, through the same authorities.
  "settings.window.get",
  "settings.window.update",
  ...agentSettingsOperations.map((operation) => operation.command),
  "todos.list",
  "todos.read",
  "todos.create",
  "todos.update",
  "todos.update-many",
  "todos.select",
  "todos.snooze",
  "todos.unsnooze",
  "todos.promote-topic",
  ...chatMemoryCommands,
  ...ephemeralInstructionCommands,
  "models.list",
  "models.info",
  "models.reference",
  "models.plan-usage",
  "models.token-usage",
  "images.generate",
  "session.info",
  "session.usage",
  "session.set-model",
  "context.status",
  "sessions.list",
  "sessions.info",
  "sessions.read",
  "sessions.handoffs",
  "sessions.compact",
  "sessions.compact-batch",
  "sessions.tool-prune",
  "sessions.open",
  "sessions.review",
  "sessions.create",
  "sessions.attach",
  "sessions.fork",
  "sessions.send",
  "sessions.send-batch",
  "sessions.reply",
  "sessions.thread",
  "sessions.close-thread",
  "sessions.reports",
  "sessions.reports.read",
  "sessions.reports.acknowledge",
  "sessions.abort",
  "sessions.set-model",
  "sessions.model-switch-status",
  "sessions.rename",
  "sessions.resolve",
  "sessions.pending",
  "sessions.pending-info",
  "sessions.reorder",
  "sessions.update-queued",
  "sessions.cancel-queued",
  "sessions.steer-queued",
  "sessions.send-now",
  "sessions.clear-queue",
  "sessions.schedule",
  "sessions.scheduled",
  "sessions.scheduled-info",
  "sessions.cancel-scheduled",
  "session-labels.list",
  "sessions.set-labels",
  "sessions.set-purpose",
  "diagnostics.search",
  "projects.list",
  "projects.info",
  "projects.add",
  "projects.rename",
  "projects.remove",
  "projects.settings.get",
  "projects.settings.update",
  "worktrees.merge",
  "worktrees.merge-and-resolve",
  "worktrees.restartMergeQueue",
  "worktrees.mergeNow",
  "subagents.start",
  "subagents.follow-up",
  "subagents.abort",
  "subagents.close",
  "notifications.send",
] as const;

/** Only for a permanent Project Chat, and only for its own project. */
const MERGE_QUEUE_OPERATIONS = [
  "worktrees.mergeQueue",
  "worktrees.startMergeBatch",
  "worktrees.addToMergeBatch",
  "worktrees.requestCorrection",
  "worktrees.stopMergeBatch",
  "worktrees.holdMergeWork",
  "worktrees.setMergeBatchStart",
  "worktrees.assignQueueRepair",
] as const;

export type CakeChatRuntimeServices =
  | TriggerServices
  | AutomationNotes
  | HttpClient.HttpClient
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | Effect.Services<ReturnType<typeof invokeGlobalArtifactCommand>>
  | ApplicationState
  | DiscussionTitleRequests
  | ModelPresetPrompts
  | ProjectSessionRuntimeHost
  | IntegrationRegistry
  | PlanUsages
  | TokenUsages
  | GeneratedImages
  | PiModels
  | CakeSessionRuntimes
  | RendererRequestCoordinator
  | SessionArchiveStorage
  | SessionCatalogChanges
  | SubagentCoordinator
  | SubagentEnvironment
  | Effect.Services<ReturnType<typeof projectSessionCreation.createPrompted>>
  | TaskInputStorage
  | ProjectAccess
  | Effect.Services<ReturnType<typeof agentIds.expand>>
  | Effect.Services<ReturnType<typeof projects.addForAgent>>
  | Effect.Services<ReturnType<typeof projects.renameForAgent>>
  | Effect.Services<ReturnType<typeof worktreeMerges.resolveSessionWorktree>>
  | Exclude<
      Effect.Services<ReturnType<typeof worktreeMerges.merge>>,
      WorktreeLandingCoordinator | WorktreeLandingAgent | WorktreeLandingCompletion
    >;

const handoffForProjectChat = Effect.fn("CakeChats.handoffForProjectChat")(function* (
  projectPath: string,
  input: { sessionId: string; configuration: ChatConfiguration },
) {
  const sessionId = yield* sessionReferences.resolve(
    input.sessionId,
    projectChatSessionId(projectPath),
  );
  const location = yield* findLocation({ sessionId });
  if (
    location.projectPath !== projectPath ||
    !(yield* ApplicationState).snapshot().projects.some(({ path }) => path === projectPath) ||
    !(yield* (yield* ProjectAccess).isAllowed(projectPath))
  )
    return yield* new ProjectSessionError({
      operation: "sessions.handoff",
      message: "Only the owning Project Chat can hand off this session.",
    });

  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const recovery = yield* Effect.serviceOption(RuntimeRecoveryStorage);
  const landing = yield* Effect.serviceOption(WorktreeLandingCoordinator);
  if (Option.isNone(bindings) || Option.isNone(recovery) || Option.isNone(landing))
    return yield* new ProjectSessionError({
      operation: "sessions.handoff",
      message: "Session handoff is unavailable in this host.",
    });
  return yield* handoff({ sessionId, configuration: input.configuration }).pipe(
    Effect.provideService(SessionBindingStorage, bindings.value),
    Effect.provideService(RuntimeRecoveryStorage, recovery.value),
    Effect.provideService(WorktreeLandingCoordinator, landing.value),
  );
}, Effect.scoped);

/** A widget that uses the controls of global Cake Chat under its own name. */
export interface WidgetActor {
  /** From `widgetAddress`. */
  readonly sessionId: string;
  readonly title: string;
  /** Runs what only a window can do. */
  readonly requestWindow: (invocation: {
    readonly name: string;
    readonly arguments: JsonValue;
  }) => Effect.Effect<JsonValue, RendererRequestCoordinatorError>;
}

/** Shared composition for global and project-scoped permanent chats. */
export const acquireOptions = Effect.fn("CakeChats.acquireOptions")(function* ({
  configuration,
  target,
  newSession,
  sideChatSessionId,
  initialConfiguration,
  widget,
}: {
  /** With it, `target` is what is reached and the widget is who does it. */
  readonly widget?: WidgetActor;
  readonly sideChatSessionId?: string;
  readonly initialConfiguration?: CakeSessionRuntimeAcquireOptions["runtime"]["initialConfiguration"];
  readonly configuration: CakeChatRuntimeConfiguration;
  readonly target: CakeChatTarget;
  readonly newSession: boolean;
}): Effect.fn.Return<CakeSessionRuntimeAcquireOptions, never, CakeChatRuntimeServices> {
  const application = yield* ApplicationState;
  /** Who owns what is made, linked and granted here. */
  const actorSessionId = widget?.sessionId ?? target.sessionId;
  const senderSessionId = widget?.sessionId ?? sideChatSessionId ?? target.sessionId;
  /** Whose view of saved conversations this has, which leaves out other chats' side chats. */
  const readerSessionId = widget ? target.sessionId : senderSessionId;
  const runtimeHost = yield* ProjectSessionRuntimeHost;
  const catalogs = yield* SessionCatalogChanges;
  const sessions = yield* CakeSessionRuntimes;
  const rendererRequests = yield* RendererRequests;
  const context = Context.add(
    yield* Effect.context<CakeChatRuntimeServices>(),
    SubagentStorage,
    (yield* SubagentCoordinator).storage,
  );
  const landingCoordinator = yield* Effect.serviceOption(WorktreeLandingCoordinator);
  const landingAgent = yield* Effect.serviceOption(WorktreeLandingAgent);
  const mergeQueueStorage = yield* Effect.serviceOption(MergeQueueStorage);
  const landingCompletion = yield* Effect.serviceOption(WorktreeLandingCompletion);
  const chatConfiguration = yield* Effect.serviceOption(CakeChatConfiguration);
  const todoReports = yield* Effect.serviceOption(ProjectTodoReports);
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  const reportContext = Option.isSome(todoReports)
    ? Context.add(context, ProjectTodoReports, todoReports.value)
    : context;
  const configuredContext = Option.isSome(chatConfiguration)
    ? Context.add(reportContext, CakeChatConfiguration, chatConfiguration.value)
    : reportContext;
  const run = makePiCallbackExecutor(configuredContext);
  /** Borrows the widget builder for one call. This does not register the permanent chat as a
   * Project Session or replace its renderer binding. */
  const withWidgetHost = <A>(
    signal: AbortSignal | undefined,
    use: (host: ProjectSessionRuntimeIntegrations) => Promise<A> | undefined,
  ) =>
    run(
      Effect.acquireUseRelease(
        runtimeHost.prepare(configuration.location.workingDirectory, target.sessionId),
        ({ integrations }) =>
          Effect.tryPromise({
            try: () =>
              use(integrations) ?? Promise.reject(new Error("Widgets are unavailable here")),
            catch: widgetHostError,
          }),
        ({ release }) => release.pipe(Effect.orDie),
      ),
      { signal },
    );
  const withTemplates = <A>(use: (templates: WidgetTemplateLibrary) => Promise<A>) =>
    withWidgetHost(undefined, ({ templateLibrary }) => templateLibrary && use(templateLibrary));
  const agentControl = makeSubagentControl({
    runEffect: (effect, signal) => run(effect, { signal }),
  });
  const vscode = yield* Effect.serviceOption(VsCodeServer);
  const families = yield* SessionFamilyStorage;
  const automationEvents = yield* Effect.serviceOption(AutomationEvents);
  const archive = yield* SessionArchiveStorage;
  const artifactStorage = yield* Effect.serviceOption(ArtifactStorage);
  const artifactProjection = yield* Effect.serviceOption(ArtifactProjection);
  const clientEvents = yield* Effect.serviceOption(ClientEvents);
  const runArtifact = <A, E>(
    effect: Effect.Effect<
      A,
      E,
      ArtifactStorage | ArtifactProjection | ClientEvents | SessionFamilyStorage
    >,
  ) => {
    if (
      Option.isNone(artifactStorage) ||
      Option.isNone(artifactProjection) ||
      Option.isNone(clientEvents)
    )
      return Promise.reject(new Error("Artifact source access is unavailable"));
    return run(
      effect.pipe(
        Effect.provideService(ArtifactStorage, artifactStorage.value),
        Effect.provideService(ArtifactProjection, artifactProjection.value),
        Effect.provideService(ClientEvents, clientEvents.value),
        Effect.provideService(SessionFamilyStorage, families),
      ),
    );
  };
  const coordination = yield* SessionCoordination;
  const project = application
    .snapshot()
    .projects.find(
      (item) =>
        item.path === configuration.location.workingDirectory &&
        target.sessionId !== CAKE_CHAT_SESSION_ID,
    );
  const owningProjectChat =
    project !== undefined &&
    !sideChatSessionId &&
    target.sessionId === projectChatSessionId(project.path)
      ? project
      : undefined;
  const title = widget?.title ?? (project ? `${project.name} / Project Chat` : "Cake Chat");
  const actorKind = widget ? ("widget" as const) : ("cake-chat" as const);
  const requestWindow = (
    invocation: { readonly name: string; readonly arguments: JsonValue },
    signal: AbortSignal,
    turnIds?: readonly string[],
  ) =>
    widget
      ? widget.requestWindow(invocation)
      : rendererRequests.requestCakeChatControl(target.sessionId, invocation, signal, turnIds);
  /** Same backend authority, receipts and ProjectAccess check as every other settings writer.
   * A Project Chat's caller carries its Project, so the handler rejects every other path. */
  const invokeProjectSettings = (
    command: "projects.settings.get" | "projects.settings.update",
    input: ProjectSettingsGetInput | ProjectSettingsUpdateInput,
  ) =>
    Effect.scoped(
      backendAgentControl.invoke(command, toJsonValue(input), {
        kind: actorKind,
        sessionId: actorSessionId,
        title,
        ...(project ? { projectPath: project.path } : null),
      }),
    ).pipe(
      Effect.flatMap((result) => {
        const failure = Schema.decodeUnknownOption(
          Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
        )(result);
        return Option.isSome(failure)
          ? Effect.fail(new AgentControlError({ message: failure.value.error }))
          : Effect.succeed(result ?? null);
      }),
    );
  /** Global defaults to its own list; a registered project path selects its canonical list. */
  const todoScope = project?.path ?? CAKE_CHAT_TODO_SCOPE;
  const globalPermanent = target.sessionId === CAKE_CHAT_SESSION_ID && !sideChatSessionId;
  const scopedTodoList = Effect.fn("CakeChats.scopedTodoList")(function* (path?: string) {
    if (path === undefined && !owningProjectChat) return todoScope;
    const requested = path ?? todoScope;
    if (
      (!globalPermanent && !owningProjectChat) ||
      !(yield* sharedTodos.allowedTodoProject(target.sessionId, requested))
    )
      return yield* new ProjectError({
        operation: "todoScope",
        message: "Project to-do list is not available in this chat",
      });
    return requested;
  });
  /** The list to look in for each ID. Only global Cake Chat can reach another list than its own. */
  const listsOwningTodos = Effect.fn("CakeChats.listsOwningTodos")(function* (
    ids: readonly string[],
  ) {
    const scope = yield* scopedTodoList();
    const own = globalPermanent
      ? new Set((yield* projectTodos.lookup(scope, ids)).map((item) => item.id))
      : new Set(ids);
    const shared = yield* sharedTodos.findSharedTodos(
      target.sessionId,
      ids.filter((id) => !own.has(id)),
    );
    return new Map(ids.map((id) => [id, shared.get(id)?.scope ?? scope]));
  });
  const listOwningTodo = (id: string) =>
    Effect.map(listsOwningTodos([id]), (lists) => lists.get(id) ?? todoScope);
  const modelPresets = () => cakeModelCatalog(application.snapshot());
  const getRuntimeOptions = () => runtimeOptions;
  const browserRequest = async (
    operation: "enter" | "cdp" | "events",
    fields: {
      startupUrl?: string;
      method?: string;
      params?: JsonObject;
      timeoutMs?: number;
      methods?: readonly string[];
      limit?: number;
      clear?: boolean;
    },
    signal: AbortSignal,
  ) => {
    const result = await run(
      rendererRequests.requestBrowserNative(
        target.sessionId,
        {
          operation,
          workspacePath: configuration.location.workingDirectory,
          ...fields,
        },
        signal,
      ),
      { signal },
    );
    const decoded = await Schema.decodeUnknownPromise(
      cakeRpcPayloadSchemas["respond-browser-native"].fields.result,
    )(result);
    if (decoded.status === "failed") throw new Error(decoded.message);
    return decoded;
  };
  const homeUrl = () => {
    const state = application.snapshot();
    return browserHomeUrl(
      state.projects.find(({ path }) => path === project?.path)?.settings?.browserDefaultUrl,
      state.browserHomeUrl,
    );
  };
  const browserControl: BrowserControl = {
    enter: async (signal) => {
      const result = await browserRequest("enter", { startupUrl: homeUrl() }, signal);
      if (result.status !== "completed") throw new Error("Browser Mode is unavailable");
    },
    cdp: (method, params, signal, timeoutMs) =>
      browserRequest(
        "cdp",
        { method, params, ...(timeoutMs === undefined ? undefined : { timeoutMs }) },
        signal,
      ),
    events: (methods, limit, clear, signal) =>
      browserRequest("events", { methods, limit, clear }, signal),
  };
  const landWorktree = (reference: string, signal: AbortSignal, resolve: boolean) =>
    run(
      Effect.gen(function* () {
        if (
          Option.isNone(landingCoordinator) ||
          Option.isNone(landingAgent) ||
          Option.isNone(landingCompletion)
        )
          return yield* new WorktreeLandingError({
            operation: "merge",
            message: "Managed Worktree landing is unavailable",
          });
        const worktree = yield* worktreeMerges.resolveSessionWorktree(
          yield* sessionReferences.resolve(reference, actorSessionId),
        );
        const input = { ...worktree, callerSessionId: actorSessionId };
        const landing = resolve
          ? worktreeMerges.mergeAndResolve(input).pipe(Effect.map(toJsonValue))
          : worktreeMerges.merge(input).pipe(Effect.map(toJsonValue));
        return yield* landing.pipe(
          Effect.provideService(WorktreeLandingCoordinator, landingCoordinator.value),
          Effect.provideService(WorktreeLandingAgent, landingAgent.value),
          Effect.provideService(WorktreeLandingCompletion, landingCompletion.value),
        );
      }),
      { signal },
    );
  const runtimeOptions: CakeSessionRuntimeAcquireOptions = {
    profile: { _tag: "CakeChatSession" },
    ...(project
      ? {
          // Project Chat can itself read other projects' memory. Its subagents cannot.
          subagentProjectReads: (projectPath, executingTurnIds) =>
            projectPath === project.path
              ? makeSubagentProjectReads(
                  projectPath,
                  executingTurnIds,
                  Option.getOrUndefined(memory),
                  run,
                )
              : undefined,
        }
      : null),
    admitTurn: (input, accept) => {
      const message = parseCrossSessionMessage(input.text);
      const userText =
        input.internal === undefined
          ? input.text
          : input.internal._tag === "UserWithReminders"
            ? input.internal.userText
            : undefined;
      const sourceEvent =
        Option.isSome(automationEvents) &&
        !sideChatSessionId &&
        userText !== undefined &&
        !message &&
        !parseScheduledMessage(input.text)
          ? publishChatAutomationEvent({
              event: "user-message-received",
              eventId: input.turnId,
              sessionId: target.sessionId,
              text: userText,
              ...(project === undefined ? null : { projectPath: project.path }),
            }).pipe(Effect.provideService(AutomationEvents, automationEvents.value))
          : Effect.void;
      return coordination.checkStorage().pipe(
        Effect.andThen(
          sessionFamilyAdmission
            .admitTurn(
              senderSessionId,
              {
                cwd: configuration.location.workingDirectory,
                activeRoot: configuration.location.sessionDirectory,
                resolvedRoot: configuration.location.sessionDirectory,
              },
              input,
              message
                ? coordination
                    .bindTurn(senderSessionId, message.metadata.messageId, input.turnId)
                    .pipe(Effect.andThen(accept))
                : accept,
            )
            .pipe(
              Effect.provideService(SessionFamilyStorage, families),
              Effect.provideService(SessionArchiveStorage, archive),
            ),
        ),
        Effect.andThen(sourceEvent),
      );
    },
    onTurnSettled: Effect.fn("CakeChats.onTurnSettled")(function* (event) {
      if (
        Option.isSome(automationEvents) &&
        !sideChatSessionId &&
        event.outcome === "complete" &&
        event.result?.stopReason === "stop" &&
        event.result.entryId
      )
        yield* publishChatAutomationEvent({
          event: "assistant-response-completed",
          eventId: `${target.sessionId}:${event.result.entryId}`,
          sessionId: target.sessionId,
          sourceMessageId: event.result.entryId,
          text: event.result.text,
          ...(project === undefined ? null : { projectPath: project.path }),
        }).pipe(Effect.provideService(AutomationEvents, automationEvents.value));
      yield* coordination.settleTurn(event.turnId, event.outcome);
      const turn = (yield* families.state()).turns.find((item) => item.turnId === event.turnId);
      const text = turn ? implicitTurnResultFor(event.result, turn.senderSessionId) : undefined;
      if (turn)
        yield* families.settleTurn(
          event.turnId,
          event.outcome,
          text
            ? {
                outcome: "result",
                text,
                ...(event.result?.entryId
                  ? { resultMessageRef: messageReference(senderSessionId, event.result.entryId) }
                  : null),
              }
            : undefined,
          event.stop,
          undefined,
          event.result?.answeredTurnIds,
        );
      yield* catalogs.publish({
        _tag: "CakeChatSessionChanged",
        sessionId: target.sessionId,
        resolved: false,
      });
    }),
    onTurnActivityChanged: catalogs.publish({
      _tag: "CakeChatSessionChanged",
      sessionId: target.sessionId,
      resolved: false,
    }),
    onSessionChanged: catalogs.publish({
      _tag: "CakeChatSessionChanged",
      sessionId: target.sessionId,
      resolved: false,
    }),
    onRelease: rendererRequests.releaseSession({
      _tag: "CakeChatSession",
      sessionId: target.sessionId,
    }),
    runtime: {
      cwd: configuration.location.workingDirectory,
      generateInlineWidget: (input) =>
        withWidgetHost(input.signal, (host) => host.generateInlineWidget?.(input)),
      reviseInlineWidget: (input) =>
        withWidgetHost(input.signal, (host) => host.reviseInlineWidget?.(input)),
      renderAuthoredWidget: (input) =>
        withWidgetHost(input.signal, (host) => host.renderAuthoredWidget?.(input)),
      buildChosenModelWidget: (input) =>
        withWidgetHost(input.signal, (host) => host.buildChosenModelWidget?.(input)),
      buildChosenModelHtml: (input) =>
        withWidgetHost(input.signal, (host) => host.buildChosenModelHtml?.(input)),
      captureWidgetInstance: (input) =>
        withWidgetHost(input.signal, (host) => host.captureWidgetInstance?.(input)),
      templateLibrary: {
        list: () => withTemplates((templates) => templates.list()),
        read: (name) => withTemplates((templates) => templates.read(name)),
        load: (name) => withTemplates((templates) => templates.load(name)),
        save: (draft, expectedVersion) =>
          withTemplates((templates) => templates.save(draft, expectedVersion)),
        restore: (name, version) => withTemplates((templates) => templates.restore(name, version)),
        remove: (name) => withTemplates((templates) => templates.remove(name)),
      },
      compileArtifactBrowser: (language, source) =>
        withWidgetHost(undefined, (host) => host.compileArtifactBrowser?.(language, source)),
      onCakeChatInputConsumed: (text, signal) => {
        const receipt = projectTodoReceipt(splitSessionDigestReminder(text).text);
        return receipt === undefined
          ? Promise.resolve()
          : run(projectTodos.acknowledge(todoScope, receipt), { signal });
      },
      personalInstructions: async () => personalInstructions(application.snapshot(), "global"),
      cakeChatSystemPrompt: project
        ? (scope, prompt) => {
            const current = application
              .snapshot()
              .projects.find((item) => item.path === project.path);
            return [
              "## Project Chat scope",
              `You are the permanent Project Chat for ${JSON.stringify(project.name)} at ${JSON.stringify(project.path)}.`,
              `Your messaging address is ${sessionReference(target.sessionId)}. Your history and memory belong only to this project; global Cake Chat is a separate conversation at cake-chat.`,
              "Stay in this project; ask before forwarding elsewhere. Delegate with this root as projectPath/workspacePath.",
              "VS Code/Terminal use this root. Keep discussion primary.",
              "Chats have separate memories; share focused requests/refs, not whole histories or repeated relays.",
              owningProjectChat && projectChatAutoMergePrompt(current),
              owningProjectChat &&
                scope !== "side-chat" &&
                [
                  "## Composer recommendation",
                  "While no to-do needs attention, the user sees one suggestion above the message box, labelled “Suggested”, and opens, skips or closes it there; the <cake-subject> note names it. While one needs attention, they see only that there, labelled “Needs you”.",
                  'You set the order: cake {command:"todos.recommend", input:{items:[{id, reason, nextStep}], replace?}}, best first. input:{} only reads it.',
                  "When the user switches subjects, consider the last few exchanges, not just the last message. After filing the new subject, if they left a proposal awaiting a decision, an unresolved question or agreed work not started, call todos.recommend {resume:{subjectId,reason,nextStep}} with the previous topic or to-do ID. Use the conversation in context, not a history scan. No new to-do.",
                  "Give one short recap of what was agreed and the next decision as a question. Skip active, settled, superseded, duplicate, deferred or stale discussions. Withdraw one with todos.recommend {dismiss:{subjectId}}. Mark items the user explicitly put first with priority:true; they precede discussions, then ordinary backlog.",
                  "Unless the user told you otherwise: first what they said is urgent; then what only waits for them, a finished design that needs a yes before an open question; then confirmed problems, most harmful first; then what can be closed.",
                  "A to-do the user skipped stays last, also when you rank it. Only if they ask for it again, rank it with bringBack:true.",
                  "nextStep is something the user can do or say, never agent work described as theirs.",
                  "If the result has mayBeOld for a to-do, its Latest update can be out of date. Check those sessions before you tell the user that it waits for them, and correct or close the to-do first.",
                  "Update it during a turn you are already in, after your to-do edits, when something changes what the user should do next, such as a to-do that starts or stops waiting for them. When a ranked to-do changes, your reason for it is outdated and no longer shown. After your list, Cake goes on with the oldest.",
                ].join("\n"),
              prompt?.fixed
                ? projectTodoGuidance("Project Chat").join("\n")
                : projectTodoBaseline(current?.todos ?? emptyProjectTodos()),
              current?.settings?.projectChatInstructions,
            ]
              .filter(Boolean)
              .join("\n\n");
          }
        : (_scope, prompt) =>
            prompt?.fixed
              ? projectTodoGuidance("Cake Chat").join("\n")
              : projectTodoBaseline(
                  application.snapshot().cakeChatTodos ?? emptyProjectTodos(),
                  "Cake Chat",
                ),
      ...(owningProjectChat
        ? {
            recommendedTodo: (signal: AbortSignal) =>
              run(composerRecommendation(owningProjectChat.path), { signal }),
            onRecommendedTodoOpened: (todoId: string) =>
              run(discussed(owningProjectChat.path, todoId)),
          }
        : null),
      sessionReferences: {
        resolve: (reference, signal) =>
          reference === "parent" && sideChatSessionId
            ? Promise.resolve(target.sessionId)
            : run(sessionReferences.resolve(reference, actorSessionId), { signal }),
        expandIds: (command, input, signal) => run(agentIds.expand(command, input), { signal }),
      },
      snapshotPromptFiles: (text, promptFiles, signal) =>
        run(
          snapshotPromptFiles({
            text,
            promptFiles,
            senderSessionId: actorSessionId,
            workingDirectory: configuration.location.workingDirectory,
          }),
          { signal },
        ),
      agentDir: configuration.agentDirectory,
      sessionDir: configuration.location.sessionDirectory,
      newSession,
      initialConfiguration,
      sessionId: target.sessionId,
      // A Project Chat never writes shared Cake Chat guidance; projects.settings.* is
      // restricted to its own Project by the backend handler.
      allowedCakeOperations: project
        ? [
            ...CAKE_CHAT_OPERATIONS.filter((command) => !command.startsWith("settings.cake-chat.")),
            ...(owningProjectChat
              ? [
                  "todos.recommend",
                  "sessions.set-landing-hold",
                  "sessions.set-fast-track",
                  "sessions.handoff",
                  ...MERGE_QUEUE_OPERATIONS,
                ]
              : []),
          ]
        : CAKE_CHAT_OPERATIONS,
      persistArtifact: (artifact, stagedState, inPlace) =>
        runArtifact(
          Effect.gen(function* () {
            const publication = {
              sessionId: actorSessionId,
              lineageId: yield* Schema.decodeUnknownEffect(ArtifactLineageId)(artifact.id),
              snapshot: artifact,
              workingDirectory: configuration.location.workingDirectory,
              stagedState,
            };
            const revision = yield* artifact.revision === 1
              ? artifactWorkflows.create(publication)
              : artifactWorkflows.publish({
                  ...publication,
                  inPlace,
                  expectedLatestRevision: yield* Schema.decodeUnknownEffect(ArtifactRevisionNumber)(
                    artifact.revision - 1,
                  ),
                });
            const record = artifactRevisionToRecord(revision);
            const events = yield* ClientEvents;
            events.broadcast({ type: "artifact-updated", record });
            if (stagedState)
              events.broadcast({
                type: "artifact-state-invalidated",
                lineageId: revision.lineageId,
              });
            return record;
          }),
        ),
      readArtifact: (reference) => runArtifact(agentArtifactAccess.read(actorSessionId, reference)),
      resolveArtifact: (reference) =>
        runArtifact(agentArtifactAccess.resolve(actorSessionId, reference)),
      hasLinkedArtifacts: () =>
        runArtifact(artifactWorkflows.hasEffectiveSessionArtifacts(actorSessionId)),
      listArtifactMetadata: () => runArtifact(agentArtifactAccess.listMetadata(actorSessionId)),
      historyArtifact: (reference) =>
        runArtifact(agentArtifactAccess.historyMetadata(actorSessionId, reference)),
      resolveArtifactForPresentation: (reference) =>
        runArtifact(agentArtifactAccess.resolveForPresentation(actorSessionId, reference)),
      linkArtifact: (reference) => runArtifact(agentArtifactAccess.link(actorSessionId, reference)),
      readArtifactState: (lineageId) =>
        runArtifact(
          Effect.gen(function* () {
            return yield* artifactState.read({
              sessionId: actorSessionId,
              lineageId: yield* Schema.decodeUnknownEffect(ArtifactLineageId)(lineageId),
            });
          }),
        ),
      replaceArtifactState: (input) =>
        runArtifact(artifactState.replaceWithReceipt({ ...input, sessionId: actorSessionId })),
      updateArtifactState: (input) =>
        runArtifact(artifactState.updateWithReceipt({ ...input, sessionId: actorSessionId })),
      readWidgetGuide: (lineageId) =>
        runArtifact(artifactState.readGuide({ sessionId: actorSessionId, lineageId })),
      cakeChatWorktrees: {
        merge: (reference, signal) => landWorktree(reference, signal, false),
        mergeAndResolve: (reference, signal) => landWorktree(reference, signal, true),
        restartMergeQueue:
          owningProjectChat && Option.isSome(landingCoordinator) && Option.isSome(mergeQueueStorage)
            ? (signal) =>
                run(
                  mergeQueue
                    .restart(owningProjectChat.path)
                    .pipe(
                      Effect.map(toJsonValue),
                      Effect.provideService(WorktreeLandingCoordinator, landingCoordinator.value),
                      Effect.provideService(MergeQueueStorage, mergeQueueStorage.value),
                    ),
                  { signal },
                )
            : undefined,
        mergeNow:
          owningProjectChat && Option.isSome(landingCoordinator) && Option.isSome(mergeQueueStorage)
            ? (input, signal) =>
                run(
                  mergeNow(
                    {
                      by: "project-chat",
                      projectPath: owningProjectChat.path,
                      sessionId: target.sessionId,
                    },
                    input,
                  ).pipe(
                    Effect.map(toJsonValue),
                    Effect.provideService(WorktreeLandingCoordinator, landingCoordinator.value),
                    Effect.provideService(MergeQueueStorage, mergeQueueStorage.value),
                  ),
                  { signal },
                )
            : undefined,
      },
      mergeQueueControl:
        owningProjectChat &&
        Option.isSome(landingCoordinator) &&
        Option.isSome(landingAgent) &&
        Option.isSome(mergeQueueStorage)
          ? makeMergeQueueControl(
              { sessionId: target.sessionId, projectPath: owningProjectChat.path },
              (effect) =>
                run(
                  effect.pipe(
                    Effect.provideService(WorktreeLandingCoordinator, landingCoordinator.value),
                    Effect.provideService(WorktreeLandingAgent, landingAgent.value),
                    Effect.provideService(MergeQueueStorage, mergeQueueStorage.value),
                  ),
                ),
            )
          : undefined,
      cakeChatProjects: {
        list: (input, signal) =>
          run(projects.listForAgent(input).pipe(Effect.map(toJsonValue)), { signal }),
        info: (input, signal) =>
          run(projects.infoForAgent(input).pipe(Effect.map(toJsonValue)), { signal }),
        add: (input, signal) =>
          run(projects.addForAgent(input).pipe(Effect.map(toJsonValue)), { signal }),
        rename: (input, signal) =>
          run(projects.renameForAgent(input).pipe(Effect.map(toJsonValue)), { signal }),
        // Removal retires window navigation and session history, so it runs through the
        // invoking window's sidebar removal workflow rather than only the main transaction.
        remove: (input, signal) =>
          run(requestWindow({ name: "projects.remove", arguments: { ...input } }, signal), {
            signal,
          }),
        getSettings: (input, signal) =>
          run(invokeProjectSettings("projects.settings.get", input), { signal }),
        updateSettings: (input, signal) =>
          run(invokeProjectSettings("projects.settings.update", input), { signal }),
      },
      cakeChatInstructions: project
        ? undefined
        : {
            get: (signal) => run(getCakeChatInstructions(), { signal }),
            update: (input, signal) => run(updateCakeChatInstructions(input), { signal }),
          },
      recommendProjectTodo: owningProjectChat
        ? (input, signal) =>
            run(recommend(owningProjectChat.path, input, Option.getOrUndefined(memory)), { signal })
        : undefined,
      // Project Chat keeps its Project's list; global Cake Chat keeps its own separate list.
      projectTodos: {
        select: (input, signal) =>
          run(
            projectTodos
              .mutateUser(todoScope, { _tag: "Select", ...input })
              .pipe(Effect.map(({ selectedId }) => ({ selectedId }))),
            { signal },
          ),
        list: (input, signal) =>
          run(
            scopedTodoList(input.projectPath).pipe(
              Effect.flatMap((scope) => projectTodoAssociations.list(scope, input)),
            ),
            { signal },
          ),
        read: (ids, signal) => run(projectTodoAssociations.read(ids, listsOwningTodos), { signal }),
        create: (input, signal, onCreating) =>
          run(
            scopedTodoList(input.projectPath).pipe(
              Effect.flatMap((scope) => projectTodoAssociations.create(scope, input, onCreating)),
            ),
            { signal },
          ),
        update: (input, signal) =>
          run(
            listOwningTodo(input.id).pipe(
              Effect.flatMap((scope) => projectTodoAssociations.update(scope, input)),
            ),
            { signal },
          ),
        updateMany: (input, signal) =>
          run(
            Effect.gen(function* () {
              const scopes = new Set((yield* listsOwningTodos(input.map(({ id }) => id))).values());
              if (scopes.size !== 1)
                return yield* new ProjectError({
                  operation: "todoScope",
                  message: "An atomic to-do update must belong to one list",
                });
              return yield* projectTodoAssociations.updateMany([...scopes][0] ?? todoScope, input);
            }),
            { signal },
          ),
      },
      projectChatInstructions: {
        get: (input, signal) => run(projectChatInstructions.get(input, project?.path), { signal }),
        update: (input, signal) =>
          run(projectChatInstructions.update(input, project?.path), { signal }),
      },
      cakeChatPreferences: () =>
        application.snapshot().cakeChatPreferences ?? defaultCakeChatPreferences(),
      browserControl,
      vscodeControl: project
        ? makeVscodeControl({
            request: (name, input, signal) =>
              run(
                rendererRequests.requestCakeChatControl(
                  target.sessionId,
                  { name, arguments: input },
                  signal,
                ),
                { signal },
              ),
            runScript: (source, input, signal) => {
              if (Option.isNone(vscode))
                return Promise.reject(new Error("VS Code is unavailable in this host"));
              return run(vscode.value.runProjectScript(project.path, source, input), { signal });
            },
          })
        : undefined,
      slashCommands: cakeChatBuiltinSlashCommands.map((command) => command.name),
      requestUi: async () => undefined,
      modelPresets,
      integrationModels: makeIntegrationModelControl(run, modelPresets),
      planUsage: (signal) => run(readPlanUsages(), signal),
      tokenUsage: (request, signal) =>
        run(
          Effect.flatMap(TokenUsages, (usages) => usages.read(request)),
          signal,
        ),
      generateImage: (request, signal) => run(generateImage(request), { signal }),
      resolveModelSelection: (selection, caller, launch) =>
        resolveCakeModelSelection(selection, modelPresets(), caller, launch),
      fastMode: {
        get: () => application.snapshot().fastModeSessionIds.includes(target.sessionId),
        set: (enabled) => run(setSessionFastMode(target.sessionId, enabled)).then(() => undefined),
      },
      sessionTitleChanged: (sessionId) =>
        run(
          catalogs.publish({
            _tag: "CakeChatSessionChanged",
            sessionId,
            resolved: false,
          }),
        ),
      agentControl: agentControl(getRuntimeOptions, configuration.location.workingDirectory),
      attachmentReferenceControl: makeAttachmentReferenceControl(actorSessionId, run),
      handoffSession: owningProjectChat
        ? (input, signal) => run(handoffForProjectChat(owningProjectChat.path, input), { signal })
        : undefined,
      sessionReadControl: {
        handoffs: (reference, signal) =>
          run(Effect.scoped(sessionTranscripts.handoffs(reference, readerSessionId)), { signal }),
        read: (input, signal) =>
          run(Effect.scoped(sessionTranscripts.read(input, readerSessionId)), { signal }),
      },
      messageReferenceControl: {
        list: (input, signal) =>
          run(Effect.scoped(messageReferences.list(input).pipe(Effect.map(toJsonValue))), {
            signal,
          }),
        read: (input, signal) =>
          run(
            Effect.scoped(
              messageReferences.read(input).pipe(
                Effect.tap((result) => grantMessageAttachments(actorSessionId, result.message)),
                Effect.map(toJsonValue),
              ),
            ),
            { signal },
          ),
        open: (input, signal) =>
          run(
            requestWindow(
              { name: "sessions.open", arguments: messageNavigationTarget(input.ref) },
              signal,
            ),
            { signal },
          ),
      },
      globalControl: {
        tools: cakeChatControlTools()
          .filter(
            (tool) =>
              !project || !SHARED_VSCODE_OPERATIONS.some((command) => command === tool.command),
          )
          .map((tool) => ({
            ...tool,
            parameters: Schema.decodeUnknownSync(jsonObjectSchema)(tool.parameters),
            examples: tool.examples?.map((example) => ({
              ...example,
              input:
                example.input === undefined
                  ? undefined
                  : Schema.decodeUnknownSync(jsonObjectSchema)(example.input),
            })),
          })),
        // Pi requires a Promise callback; this is the final adapter from the
        // Cake-owned control Effect to the Pi runtime callback contract.
        invoke: (invocation, signal) =>
          run(
            Effect.gen(function* () {
              const inputs = yield* TaskInputStorage;
              const argumentsObject = yield* Schema.decodeUnknownEffect(jsonObjectSchema)(
                invocation.arguments,
              );
              if (invocation.name === "sessions.send")
                invocation = {
                  ...invocation,
                  arguments: {
                    ...argumentsObject,
                    sessionId: yield* sessionReferences.messageTarget(
                      (yield* Schema.decodeUnknownEffect(
                        Schema.Struct({ sessionId: Schema.optionalKey(Schema.String) }),
                      )(argumentsObject)).sessionId,
                      senderSessionId,
                    ),
                  },
                };
              else if (
                invocation.name !== "sessions.compact" &&
                invocation.name !== "sessions.tool-prune" &&
                invocation.name !== "sessions.review" &&
                Schema.is(Schema.String)(argumentsObject.sessionId)
              )
                invocation = {
                  ...invocation,
                  arguments: {
                    ...argumentsObject,
                    sessionId:
                      argumentsObject.sessionId === "parent" && sideChatSessionId
                        ? target.sessionId
                        : yield* sessionReferences.resolve(
                            argumentsObject.sessionId,
                            actorSessionId,
                          ),
                  },
                };
              const args = yield* Schema.decodeUnknownEffect(
                Schema.Struct({ sessionId: Schema.optionalKey(Schema.String) }),
              )(invocation.arguments);
              if (invocation.name === "sessions.send" && args.sessionId === senderSessionId)
                return {
                  ok: false,
                  command: "sessions.send",
                  error:
                    "A session thread requires two different sessions; provide an explicit sessionId.",
                };
              yield* Effect.scoped(validateMessageReferenceControl(invocation));
              const forwarded = yield* forwardTaskInputControl(actorSessionId, invocation);
              // Explicit selection reads are allowed. Attachment pixels use the scoped
              // attachments.read capability rather than renderer previews or filesystem paths.
              if (
                invocation.name.startsWith("sessions.") &&
                ![
                  "sessions.send",
                  "sessions.schedule",
                  "sessions.info",
                  "sessions.open",
                  "sessions.review",
                  "sessions.set-landing-hold",
                  "sessions.set-fast-track",
                  "sessions.abort",
                  "sessions.compact",
                  "sessions.compact-batch",
                  "sessions.tool-prune",
                  "sessions.rename",
                  "sessions.resolve",
                  "sessions.set-labels",
                ].includes(invocation.name) &&
                args.sessionId !== undefined &&
                // A chat's own task inputs never hide its own schedules or metadata from it.
                args.sessionId !== target.sessionId &&
                (yield* inputs.isRecipient(args.sessionId))
              )
                return {
                  ok: false,
                  error:
                    "This session contains task inputs. Open the Project Session to inspect its content.",
                };
              return invocation.name === "sessions.fork"
                ? sideChatSessionId
                  ? {
                      ok: false,
                      error:
                        "Task forks originate from permanent Project Chat or global Cake Chat, not a Side Session",
                    }
                  : toJsonValue(
                      yield* forkAgentContext(
                        yield* Schema.decodeUnknownEffect(AgentContextFork)(forwarded.arguments),
                        makeSubagentParent(
                          getRuntimeOptions(),
                          target.sessionId,
                          configuration.location.workingDirectory,
                          (effect, signal) => run(effect, { signal }),
                        ),
                        project?.path,
                        invocation.anchorPartId,
                      ),
                    )
                : invocation.name === "sessions.create"
                  ? yield* Effect.scoped(
                      Effect.gen(function* () {
                        const input = yield* Schema.decodeUnknownEffect(AgentProjectSessionCreate)(
                          forwarded.arguments,
                        );
                        const selected = yield* Schema.decodeUnknownEffect(
                          Schema.Struct({ inputRefs: inputRefsSchema }),
                        )(forwarded.arguments);
                        return toJsonValue(
                          yield* projectSessionCreation.createPrompted({
                            ...input,
                            projectPath: input.workspacePath,
                            source: { sessionId: senderSessionId, kind: actorKind, title },
                            senderWorkingDirectory: project?.path,
                            attachments: selected.inputRefs.map((reference) => ({
                              kind: "forwarded-input" as const,
                              name: "Attachment",
                              reference,
                            })),
                            ...(widget
                              ? null
                              : {
                                  requester: {
                                    sessionId: target.sessionId,
                                    kind: "cake-chat" as const,
                                    title,
                                  },
                                }),
                          }),
                        );
                      }),
                    )
                  : ((yield* Effect.scoped(
                      backendAgentControl.invoke(forwarded.name, forwarded.arguments, {
                        kind: actorKind,
                        sourceEntryId: forwarded.sourceEntryId,
                        toolCallId: forwarded.toolCallId,
                        sessionId: [
                          "sessions.info",
                          "sessions.send",
                          "sessions.reply",
                          "sessions.thread",
                          "sessions.close-thread",
                          "sessions.set-landing-hold",
                          "sessions.set-fast-track",
                          "sessions.set-model",
                          "sessions.abort",
                        ].includes(forwarded.name)
                          ? senderSessionId
                          : actorSessionId,
                        title: sideChatSessionId ? `Side chat of ${title}` : title,
                        ...(project ? { projectPath: project.path } : null),
                        ...(sideChatSessionId || widget || !requestsCheck(forwarded.arguments)
                          ? null
                          : {
                              commandDirectory: yield* commandDirectory(
                                target.sessionId,
                                configuration.location.workingDirectory,
                              ),
                            }),
                      }),
                    )) ??
                    (yield* requestWindow(
                      forwarded,
                      signal,
                      yield* sessions.executingTurnIds({
                        ...configuration.location,
                        sessionId: senderSessionId,
                      }),
                    )));
            }).pipe(Effect.orDie),
            { signal },
          ),
      },
    },
  };
  return runtimeOptions;
});
