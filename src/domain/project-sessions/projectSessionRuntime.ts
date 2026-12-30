import { requestsCheck } from "../../contracts/triggers/agent-triggers";
import { commandDirectory, type TriggerServices } from "../triggers/agentConditions";
import type { AutomationNotes } from "../../services/storage/AutomationNotes";
import { catalogHandoffs } from "../../services/storage/sessionHandoffChain";
import { subjectDialogue } from "./subjectSessions";
import { prepareHandoffDialogue } from "./handoffDialogue";
import { personalInstructions } from "../../contracts/application/personal-instructions";
import { sessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { projectSessionPurposePrompt } from "./projectSessionPurposePrompt";
import type { MergeReadiness } from "../../contracts/worktrees/auto-merge";
import type { DiscussionTitleRequests } from "../../services/discussion-sessions/DiscussionTitleRequests";
import { makeMergeQueueControl } from "../worktrees/mergeManager";
import * as autoMergeReadiness from "../worktrees/autoMergeReadiness";
import {
  heldWorkerPrompt,
  projectAutoMergeBlock,
  workerAutoMergePrompt,
} from "../worktrees/autoMergeHandoff";
import { isDirectProjectChatDelegation } from "../../contracts/worktrees/auto-merge-delegation";
import { makeTurnLifecycle } from "./projectSessionTurnLifecycle";
import type { invokeGlobalArtifactCommand } from "../artifacts/globalArtifacts";
import type { AutomationRecords } from "../../services/automations/AutomationRecords";
import type { AutomationConfiguration } from "../../services/automations/AutomationConfiguration";
import * as sessionFamilyAdmission from "../session-families/sessionFamilyAdmission";
import * as backendAgentControl from "../application/agentControl";
import type { PiSettings } from "../../services/pi/PiSettings";
import type { McpSettings } from "../../services/pi/McpSettings";
import type { WidgetPackages } from "../../services/widgets/WidgetPackages";
import type { SessionCoordination } from "../../services/session-catalogs/SessionCoordination";
import { CakeChatConfiguration } from "../../services/cake-chats/CakeChatConfiguration";
import { ProjectTodoReports } from "../../services/projects/ProjectTodoReports";
import * as sessionFamilyMessaging from "../session-families/sessionFamilyMessaging";
import * as projectSessionAgentPolicy from "./projectSessionAgentPolicy";
import { cakeModelCatalog, resolveCakeModelSelection } from "../model-presets/cake-model-selection";
import { makeIntegrationModelControl } from "../model-presets/integration-model-control";
import type { saveLinkedImages } from "../worktrees/linkedImages";
import * as projectSessionLocations from "./projectSessionLocations";
import { makeSessionMemoryControl } from "../cake-chats/chatMemoryControl";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import * as projectChatInstructions from "../projects/projectChatInstructions";
import * as agentIds from "./agentIds";
import * as sessionReferences from "./sessionReferences";
import * as managedWorktrees from "../worktrees/managedWorktrees";
import * as worktreeMerges from "../worktrees/worktreeMerges";
import { WorktreeLandingCoordinator } from "../../services/worktrees/WorktreeLandingCoordinator";
import { WorktreeLandingAgent } from "../../services/worktrees/WorktreeLandingAgent";
import { WorktreeLandingCompletion } from "../../services/worktrees/WorktreeLandingCompletion";
import * as projectSessionCreation from "./projectSessionCreation";
import type { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import { snapshotPromptFiles } from "../../services/filesystem/prompt-files";
import * as projectSessionContinuations from "./projectSessionContinuations";
import * as projectSessionOperations from "./projectSessionOperations";
import * as sessionChats from "../conversations/sessionChats";
import { inheritTaskInputProtection } from "../conversations/taskInputs";
import { Context, Effect, Option, Schema, type FileSystem, type Path } from "effect";
import type { HttpClient } from "effect/http";
import type { ChildProcessSpawner } from "effect/process";
import type { ModelPresetPrompts } from "../../services/storage/ModelPresetPrompts";
import {
  setProjectSessionLabelsIfUnlabelled,
  setSessionFastMode,
} from "../application/application";
import type { ProjectSessionLocation } from "../../contracts/project-sessions/project-session-data";
import {
  describeMessageReferences,
  validateMessageReferenceControl,
} from "../conversations/messageReferenceForwarding";
import { grantMessageAttachments } from "../conversations/messageReferenceAccess";
import * as messageReferences from "../conversations/messageReferences";
import * as sessionTranscripts from "../conversations/sessionTranscripts";
import { messageNavigationTarget } from "../../contracts/conversations/message-reference";
import { forwardTaskInputControl } from "../cake-chats/taskInputControls";
import { makeAttachmentReferenceControl } from "../conversations/attachmentReferences";
import { makeSubagentControl } from "../subagents/subagentControl";
import {
  generateSessionTitle,
  selectInitialSessionLabels,
  utilityModelSelection,
} from "../utility-work/utilityWork";
import type { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import type { PlanUsages } from "../../services/integrations/PlanUsages";
import { TokenUsages } from "../../services/integrations/TokenUsages";
import type { GeneratedImages } from "../../services/filesystem/GeneratedImages";
import { generateImage } from "../images/generateImage";
import type { PiModels } from "../../services/pi/PiModels";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
} from "../../services/integrations/CakeSessionRuntimes";
import { ProjectSessionRuntimeHost } from "../../services/pi/ProjectSessionRuntimeHost";
import { readPlanUsages } from "../model-preferences/plan-usage";
import { makePiCallbackExecutor } from "../../services/pi/PiCallbackAdapter";
import childSessionFamilyPromptTemplate from "./prompts/child-session-family.md?raw";
import parentSessionFamilyPromptTemplate from "./prompts/parent-session-family.md?raw";
import { renderProjectSessionPrompt } from "./projectSessionPromptTemplate";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import type { ResourceMonitors } from "../application/resourceUse";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import * as projectSessionLifecycle from "./projectSessionLifecycle";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { browserHomeUrl } from "../../contracts/browser/browser-address";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { ArtifactStorage } from "../../services/storage/ArtifactStorage";
import { MessageBoardStorage } from "../../services/storage/MessageBoardStorage";
import { RuntimeRecoveryStorage } from "../../services/storage/RuntimeRecoveryStorage";
import { resolutionNamespace } from "./projectSessionResolution";
import { MergeQueueStorage } from "../../services/storage/MergeQueueStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  familyMember,
  focusSessionIds,
  landingHoldReason,
  mergesDirectly,
} from "../../contracts/session-families/session-family-document";
import type { SubagentCoordinator } from "../../services/subagents/SubagentCoordinator";
import type { SubagentEnvironment } from "../../services/subagents/SubagentEnvironment";
import { VsCodeServer } from "../../services/vscode/VsCodeServer";
import { Browser } from "../../services/browser/Browser";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import type { Terminal } from "../../services/terminal/Terminal";
import { toJsonValue } from "../../utils/to-json-value";
import { makeVscodeControl } from "../../services/pi/VscodeControlAdapter";
import { jsonObjectSchema } from "../../contracts/serialization/json-contract";

class ProjectSessionRuntimeCompositionError extends Schema.TaggedError<ProjectSessionRuntimeCompositionError>()(
  "ProjectSessionRuntimeCompositionError",
  { operation: Schema.String, message: Schema.String },
) {}

const compositionError = (operation: string, cause: unknown) =>
  new ProjectSessionRuntimeCompositionError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

/** The single Cake-owned composition point for Project Session acquisition. */
export const acquireOptions = Effect.fn("ProjectSessions.acquireOptions")(function* ({
  location,
  sessionId,
  newSession,
  preserveResolution = false,
  sideChatSessionId,
  sideChatDirectory,
  initialConfiguration,
}: {
  readonly sideChatSessionId?: string;
  /** Where the side chat's own transcript is, unlike its parent's. */
  readonly sideChatDirectory?: string;
  readonly preserveResolution?: boolean;
  readonly initialConfiguration?: CakeSessionRuntimeAcquireOptions["runtime"]["initialConfiguration"];
  readonly location: ProjectSessionLocation;
  readonly sessionId: string;
  readonly newSession: boolean;
}): Effect.fn.Return<
  CakeSessionRuntimeAcquireOptions,
  ProjectSessionRuntimeCompositionError,
  | TriggerServices
  | AutomationNotes
  | ResourceMonitors
  | AutomationRecords
  | AutomationConfiguration
  | FileSystem.FileSystem
  | Path.Path
  | HttpClient.HttpClient
  | ChildProcessSpawner.ChildProcessSpawner
  | ModelPresetPrompts
  | ApplicationState
  | DiscussionTitleRequests
  | PiModels
  | IntegrationRegistry
  | PlanUsages
  | TokenUsages
  | GeneratedImages
  | CakeSessionRuntimes
  | ProjectAccess
  | ProjectSessionConfiguration
  | ProjectSessionRuntimeHost
  | SessionCatalogChanges
  | SessionFamilyStorage
  | SessionArchiveStorage
  | SubagentCoordinator
  | SubagentEnvironment
  | ManagedWorktrees
  | Terminal
  | Effect.Services<ReturnType<typeof saveLinkedImages>>
  | TaskInputStorage
  | PiSettings
  | McpSettings
  | WidgetPackages
  | SessionCoordination
  | Effect.Services<ReturnType<typeof invokeGlobalArtifactCommand>>
> {
  const access = yield* ProjectAccess;
  const application = yield* ApplicationState;
  const archive = yield* SessionArchiveStorage;
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  const artifactStorage = yield* Effect.serviceOption(ArtifactStorage);
  const messageBoardStorage = yield* Effect.serviceOption(MessageBoardStorage);
  const recoveryStorage = yield* Effect.serviceOption(RuntimeRecoveryStorage);
  const landingCoordinator = yield* Effect.serviceOption(WorktreeLandingCoordinator);
  const landingAgent = yield* Effect.serviceOption(WorktreeLandingAgent);
  const mergeQueueStorage = yield* Effect.serviceOption(MergeQueueStorage);
  const landingCompletion = yield* Effect.serviceOption(WorktreeLandingCompletion);
  const configuration = yield* ProjectSessionConfiguration;
  const runtimeHost = yield* ProjectSessionRuntimeHost;
  const sessions = yield* CakeSessionRuntimes;
  const families = yield* SessionFamilyStorage;
  const catalogs = yield* SessionCatalogChanges;
  const browser = yield* Effect.serviceOption(Browser);
  const vscode = yield* Effect.serviceOption(VsCodeServer);
  const worktrees = yield* ManagedWorktrees;
  const context = yield* Effect.context<
    | TriggerServices
    | AutomationNotes
    | ResourceMonitors
    | AutomationRecords
    | AutomationConfiguration
    | FileSystem.FileSystem
    | Path.Path
    | HttpClient.HttpClient
    | ChildProcessSpawner.ChildProcessSpawner
    | ModelPresetPrompts
    | ApplicationState
    | DiscussionTitleRequests
    | PiModels
    | IntegrationRegistry
    | PlanUsages
    | TokenUsages
    | GeneratedImages
    | CakeSessionRuntimes
    | ProjectAccess
    | ProjectSessionConfiguration
    | ProjectSessionRuntimeHost
    | SessionCatalogChanges
    | SessionFamilyStorage
    | SessionArchiveStorage
    | SubagentCoordinator
    | SubagentEnvironment
    | ManagedWorktrees
    | Terminal
    | Effect.Services<ReturnType<typeof saveLinkedImages>>
    | TaskInputStorage
    | PiSettings
    | McpSettings
    | WidgetPackages
    | SessionCoordination
    | Effect.Services<ReturnType<typeof invokeGlobalArtifactCommand>>
  >();
  const chatConfiguration = yield* Effect.serviceOption(CakeChatConfiguration);
  const todoReports = yield* Effect.serviceOption(ProjectTodoReports);
  const reportContext = Option.isSome(todoReports)
    ? Context.add(context, ProjectTodoReports, todoReports.value)
    : context;
  const configuredContext = Option.isSome(chatConfiguration)
    ? Context.add(reportContext, CakeChatConfiguration, chatConfiguration.value)
    : reportContext;
  const run = makePiCallbackExecutor(configuredContext);
  const agentControl = makeSubagentControl({
    runEffect: (effect, signal) => run(effect, { signal }),
  });
  const modelPresets = () => cakeModelCatalog(application.snapshot());

  yield* access
    .rememberSessionLocation(location.workingDirectory, sessionId)
    .pipe(Effect.mapError((cause) => compositionError("acquireOptions", cause)));
  const preparedRuntime = yield* runtimeHost
    .prepare(location.workingDirectory, sessionId)
    .pipe(Effect.mapError((cause) => compositionError("prepareRuntime", cause)));
  const runtimeIntegrations = preparedRuntime.integrations;
  const family = yield* families
    .familyForMember(sessionId)
    .pipe(Effect.mapError((cause) => compositionError("acquireOptions", cause)));
  const member = family && familyMember(family, sessionId);
  const isChild = member?.parentSessionId !== undefined;
  // Clear former per-member resolution metadata without changing inherited
  // family resolution. Storage migrates any old archived transcript in place.
  if (
    !preserveResolution &&
    isChild &&
    !newSession &&
    (yield* archive
      .locate(sessionId, {
        cwd: location.workingDirectory,
        activeRoot: location.sessionDirectory,
        resolvedRoot: location.resolvedSessionDirectory,
      })
      .pipe(Effect.mapError((cause) => compositionError("acquireOptions", cause)))) === "resolved"
  ) {
    if (
      (yield* resolutionNamespace(sessionId, {
        cwd: location.workingDirectory,
        activeRoot: location.sessionDirectory,
        resolvedRoot: location.resolvedSessionDirectory,
      }).pipe(Effect.mapError((cause) => compositionError("acquireOptions", cause)))) === "active"
    )
      yield* managedWorktrees
        .restoreResolved(location.workingDirectory)
        .pipe(Effect.mapError((cause) => compositionError("acquireOptions", cause)));
    yield* archive
      .restoreProject(sessionId)
      .pipe(Effect.mapError((cause) => compositionError("acquireOptions", cause)));
  }
  const handoff = !sideChatSessionId
    ? (yield* catalogHandoffs().pipe(
        Effect.mapError((cause) => compositionError("acquireOptions", cause)),
      )).get(sessionId)
    : undefined;
  const memoryAllowed = access
    .isAllowed(location.projectPath)
    .pipe(
      Effect.map(
        (allowed) =>
          allowed &&
          application.snapshot().projects.some(({ path }) => path === location.projectPath),
      ),
    );
  const prior =
    handoff?.currentSessionId === sessionId
      ? yield* prepareHandoffDialogue(
          handoff.sessionIds.slice(0, -1),
          location.projectPath,
          Option.isSome(memory) && (yield* memoryAllowed) ? memory.value : undefined,
        ).pipe(Effect.mapError((cause) => compositionError("acquireOptions", cause)))
      : undefined;
  const subject = sideChatSessionId
    ? undefined
    : (yield* families
        .state()
        .pipe(
          Effect.mapError((cause) => compositionError("acquireOptions", cause)),
        )).sessionPurposes?.find((item) => item.sessionId === sessionId)?.subject;
  const dialogue = subject
    ? yield* subjectDialogue(
        location.projectPath,
        subject,
        handoff?.sessionIds ?? [sessionId],
        prior,
      ).pipe(Effect.mapError((cause) => compositionError("acquireOptions", cause)))
    : undefined;
  const inherited = dialogue
    ? (maxChars?: number) => run(dialogue(maxChars))
    : prior && (async (maxChars?: number) => prior(maxChars));
  const relationshipPrompt =
    family && member?.parentSessionId
      ? renderProjectSessionPrompt(childSessionFamilyPromptTemplate, {
          workingDirectory: member.workingDirectory,
        })
      : renderProjectSessionPrompt(parentSessionFamilyPromptTemplate);
  const appState = application.snapshot();
  const projectSettings = appState.projects.find(
    (project) => project.path === location.projectPath,
  )?.settings;
  const setupInstructions = location.managedWorktree
    ? projectSettings?.worktreeSetupInstructions.trim()
    : undefined;
  const projectInstructions = projectSettings?.customInstructions.trim();
  const projectPrompt = setupInstructions
    ? `<worktree_instructions>\n## Project worktree setup instructions\n\n${setupInstructions}\n</worktree_instructions>`
    : undefined;
  const worktreeOperationTarget = Effect.fn("ProjectSessions.worktreeOperationTarget")(function* (
    targetSessionId?: string,
  ) {
    const currentFamily = yield* families
      .familyForMember(sessionId)
      .pipe(Effect.mapError((cause) => compositionError("worktreeOperation", cause)));
    const targetId = targetSessionId ?? sessionId;
    let targetMember = currentFamily && familyMember(currentFamily, sessionId);
    if (targetSessionId !== undefined) {
      if (!currentFamily)
        return yield* compositionError(
          "worktreeOperation",
          "Only a Session Family parent can target a child session",
        );
      targetMember = currentFamily.children.find(
        (child) => child.sessionId === targetSessionId && child.parentSessionId === sessionId,
      );
      if (!targetMember)
        return yield* compositionError(
          "worktreeOperation",
          "The target must be an immediate child of the calling session",
        );
    }
    const workingDirectory = targetMember?.workingDirectory ?? location.workingDirectory;
    if (targetMember?.parentSessionId && currentFamily) {
      const parent = familyMember(currentFamily, targetMember.parentSessionId);
      if (parent?.workingDirectory === workingDirectory)
        return yield* compositionError(
          "worktreeOperation",
          "That session shares its parent's Working Directory and has no child worktree to merge or discard",
        );
    }
    const targetLocation = (yield* projectSessionLocations.locations({
      includeInactive: true,
    })).find(
      (candidate) =>
        candidate.projectPath === location.projectPath &&
        candidate.workingDirectory === workingDirectory,
    );
    if (!targetLocation?.managedWorktree)
      return yield* compositionError(
        "worktreeOperation",
        "That session does not have an isolated Cake-managed worktree",
      );
    return { sessionId: targetId, location: targetLocation };
  });
  const getRuntimeOptions = () => runtimeOptions;
  const runtimeOptions: CakeSessionRuntimeAcquireOptions = {
    profile: { _tag: "ProjectSession" },
    onInitialize: preparedRuntime.initialize,
    onRelease: preparedRuntime.release,
    onSessionChanged: catalogs.publish({
      _tag: "ProjectSessionChanged",
      sessionId,
      projectPath: location.projectPath,
      workingDirectory: location.workingDirectory,
      resolved: false,
    }),
    ...(yield* makeTurnLifecycle({
      handoffRoot: handoff && handoff.index > 1 ? handoff.sessionIds[0] : undefined,
      sessionId,
      location,
      ...(sideChatSessionId ? { sideChatSessionId } : null),
    })),
    runtime: {
      ...runtimeIntegrations,
      ...(Option.isSome(memory) && !sideChatSessionId
        ? {
            sessionMemory: makeSessionMemoryControl(
              projectChatSessionId(location.projectPath),
              sessionId,
              memory.value,
              memoryAllowed,
              makePiCallbackExecutor(
                Context.add(configuredContext, ChatMemoryStorage, memory.value),
              ),
            ),
          }
        : null),
      initialConfiguration,
      sessionReferences: {
        resolve: (reference, signal) =>
          reference === "parent" && sideChatSessionId
            ? Promise.resolve(sessionId)
            : run(sessionReferences.resolve(reference, sessionId), { signal }),
        expandIds: (command, input, signal) => run(agentIds.expand(command, input), { signal }),
      },
      agentControl: agentControl(getRuntimeOptions, location.workingDirectory),
      projectChatInstructions: {
        get: (input, signal) =>
          run(projectChatInstructions.get(input, location.projectPath), { signal }),
        update: (input, signal) =>
          run(projectChatInstructions.updateFromProjectSession(input, location.projectPath), {
            signal,
          }),
      },
      attachmentReferenceControl: makeAttachmentReferenceControl(sessionId, run),
      sessionReadControl: {
        handoffs: (reference, signal) =>
          run(
            Effect.scoped(sessionTranscripts.handoffs(reference, sideChatSessionId ?? sessionId)),
            { signal },
          ),
        read: (input, signal) =>
          run(Effect.scoped(sessionTranscripts.read(input, sideChatSessionId ?? sessionId)), {
            signal,
          }),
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
                Effect.tap((result) => grantMessageAttachments(sessionId, result.message)),
                Effect.map(toJsonValue),
              ),
            ),
            { signal },
          ),
        open: (input, signal) =>
          runtimeIntegrations.requestApplicationControl(
            {
              _tag: "InvokeAppControl",
              command: "sessions.open",
              input: messageNavigationTarget(input.ref),
            },
            signal,
          ),
      },
      cwd: location.workingDirectory,
      agentDir: configuration.agentDirectory,
      ...(inherited ? { handoffDialogue: inherited } : null),
      sessionRelationshipPrompt: () =>
        run(families.state()).then((state) => {
          const relationship = [
            projectSessionPurposePrompt(sessionPurpose(state, sessionId)),
            handoff &&
              `This is a linked session. Current owner: ${handoff.currentSessionId}. Use sessions.handoffs for the ordered chain and sessions.read for authorized original messages. Only the current session can receive new work.`,
          ]
            .filter(Boolean)
            .join("\n\n");
          if (
            sideChatSessionId ||
            location.managedWorktree?.projectPath !== location.projectPath ||
            !isDirectProjectChatDelegation(
              state,
              {
                sessionId,
                projectPath: location.projectPath,
                workspacePath: location.workingDirectory,
              },
              projectChatSessionId(location.projectPath),
            )
          )
            return relationship;
          if (
            state.spawnedSessions.some(
              (spawn) => spawn.sessionId === sessionId && spawn.landingHold === "agent-review",
            )
          )
            return `${relationship}\n\nProject Chat is handling agent review. Automatic landing is on hold. Validate, commit and report the result without declaring readiness, merging, resolving or pushing. Report genuine blockers normally. Finish this turn; only declare readiness in a new turn after release. Checks that passed on the unchanged HEAD still count then; check only later changes.`;
          const project = application
            .snapshot()
            .projects.find((item) => item.path === location.projectPath);
          const block = projectAutoMergeBlock(project);
          const status = block
            ? `Auto-merge unavailable: ${block}.`
            : Option.isNone(landingCoordinator) ||
                projectSettings?.worktreeLanding === "pull-request"
              ? "Auto-merge unavailable: this session runtime does not expose worktrees.reportReadiness."
              : workerAutoMergePrompt(project, mergesDirectly(state, sessionId));
          const hold = landingHoldReason(state, sessionId);
          return [relationship, status, hold !== undefined && heldWorkerPrompt(hold)]
            .filter(Boolean)
            .join("\n\n");
        }),
      personalInstructions: () =>
        run(families.state()).then((state) =>
          personalInstructions(
            application.snapshot(),
            sideChatSessionId ? "user" : sessionPurpose(state, sessionId),
          ),
        ),
      additionalSystemPrompt: [
        relationshipPrompt,
        projectInstructions && `## Personal project instructions\n\n${projectInstructions}`,
        projectPrompt,
      ]
        .filter(Boolean)
        .join("\n\n"),
      worktreeLanding: projectSettings?.worktreeLanding ?? "merge",
      sessionDir: configuration.sessionDirectory,
      newSession,
      sessionId,
      utilityModel: () => application.snapshot().utilityModel,
      generateSessionTitle: ({ utilityModel, firstUserMessage, signal }) =>
        run(
          generateSessionTitle({
            selection: utilityModelSelection(utilityModel),
            firstUserMessage,
          }),
          { signal },
        ),
      autoLabelSession: async ({ utilityModel, firstUserMessage, signal }) => {
        if (subject || sideChatSessionId) return;
        const state = application.snapshot();
        const project = state.projects.find((candidate) => candidate.path === location.projectPath);
        const workflow = project?.workflow;
        if (
          !project ||
          workflow?.assignments.some(
            (assignment) => assignment.sessionId === sessionId && assignment.labelIds.length > 0,
          )
        )
          return;
        const labels = [...state.globalSessionLabels, ...(workflow?.labels ?? [])];
        const labelIds = await run(
          selectInitialSessionLabels({
            selection: utilityModelSelection(utilityModel),
            firstUserMessage,
            labels,
          }),
          { signal },
        );
        if (labelIds.length > 0)
          await run(
            setProjectSessionLabelsIfUnlabelled(location.projectPath, sessionId, labelIds),
            { signal },
          );
      },
      modelPresets,
      integrationModels: makeIntegrationModelControl(run, modelPresets),
      planUsage: (signal) => run(readPlanUsages(), signal),
      tokenUsage: (request, signal) =>
        run(
          Effect.flatMap(TokenUsages, (usages) => usages.read(request)),
          signal,
        ),
      generateImage: (request, signal) => run(generateImage(request), { signal }),
      // The Subagent default model setting is Cake Chat-only: Project Session subagents
      // resolve an omitted model exactly like session launches (the default preset).
      resolveModelSelection: (selection, caller) =>
        resolveCakeModelSelection(selection, modelPresets(), caller),
      nonChatModelPreferences: () => application.snapshot().nonChatModelPreferences ?? {},
      fastMode: {
        get: () => application.snapshot().fastModeSessionIds.includes(sessionId),
        set: (enabled) => run(setSessionFastMode(sessionId, enabled)).then(() => undefined),
      },
      currentSessionControl: {
        // Used only when deferring standalone resolution during an active turn.
        // Family lifecycle always goes through the root authority below.
        resolved: () => false,
        canResolve: () => true,
        readPolicy: () => run(projectSessionAgentPolicy.read(sessionId)),
        resolveDeferredStandalone: () =>
          run(
            projectSessionLifecycle.resolveDeferredStandalone({
              sessionId,
              workingDirectory: location.workingDirectory,
            }),
          ),
        setResolved: (resolved) =>
          run(
            (resolved ? projectSessionLifecycle.resolve : projectSessionLifecycle.restore)({
              sessionId,
              workingDirectory: location.workingDirectory,
            }),
          ).then(() => undefined),
        snapshotPromptFiles: (text, promptFiles, signal) =>
          run(
            snapshotPromptFiles({
              text,
              promptFiles,
              senderSessionId: sessionId,
              workingDirectory: location.workingDirectory,
            }),
            { signal },
          ),
        createSession: (input, signal) =>
          run(
            Effect.scoped(
              projectSessionCreation.createPrompted({
                ...input,
                source: {
                  sessionId: sideChatSessionId ?? sessionId,
                  kind: "project-session",
                  title: "Project Session",
                },
                senderWorkingDirectory: location.workingDirectory,
                projectPath: location.projectPath,
              }),
            ),
            {
              signal,
            },
          ).then(toJsonValue),
        createChildSession: async (input, signal) => {
          if (
            Option.isNone(artifactStorage) ||
            Option.isNone(messageBoardStorage) ||
            Option.isNone(recoveryStorage)
          )
            throw new Error("Child assignment launch storage is unavailable");
          // Don't create a temporary sidebar row even for a background child.
          // If promotion races launch, catalog publication reveals the family.
          const inFocus = focusSessionIds(await run(families.state())).has(sessionId);
          const result = await run(
            Effect.scoped(
              sessionFamilyAdmission
                .createChild(
                  sessionId,
                  location,
                  input,
                  (childId, childLocation, newSession) =>
                    inheritTaskInputProtection(sessionId, childId).pipe(
                      Effect.mapError((error) => compositionError("createChild", error)),
                      Effect.andThen(
                        acquireOptions({
                          location: childLocation,
                          sessionId: childId,
                          newSession,
                        }),
                      ),
                    ),
                  (worktreeName) =>
                    managedWorktrees
                      .create({
                        projectPath: location.projectPath,
                        baseWorktreePath: location.workingDirectory,
                        worktreeName,
                        backgroundSetup: true,
                      })
                      .pipe(
                        Effect.map((record) => ({
                          ...location,
                          workingDirectory: record.worktreePath,
                          managedWorktree: record,
                        })),
                      ),
                  (workingDirectory) =>
                    projectSessionLocations.locations({ includeInactive: true }).pipe(
                      Effect.flatMap((locations) => {
                        const childLocation = locations.find(
                          (candidate) =>
                            candidate.projectPath === location.projectPath &&
                            candidate.workingDirectory === workingDirectory,
                        );
                        return childLocation
                          ? Effect.succeed(childLocation)
                          : Effect.fail(
                              compositionError(
                                "createChild",
                                `Child Working Directory unavailable: ${workingDirectory}`,
                              ),
                            );
                      }),
                    ),
                  (workingDirectory) => managedWorktrees.discard(workingDirectory, false),
                )
                .pipe(
                  Effect.provideService(ArtifactStorage, artifactStorage.value),
                  Effect.provideService(MessageBoardStorage, messageBoardStorage.value),
                  Effect.provideService(RuntimeRecoveryStorage, recoveryStorage.value),
                ),
            ),
            { signal },
          );
          // Register background children for live observation too; opening them is optional.
          // This best-effort client request is not an admission dependency.
          if (result.launch.status !== "failed" && !inFocus)
            void runtimeIntegrations
              .requestApplicationControl(
                {
                  _tag: "ProjectChildSession",
                  childSessionId: result.childSessionId,
                  title: input.title,
                  familyId: result.familyId,
                  familyChildOrder: result.familyChildOrder,
                  familyDepth: result.familyDepth,
                  workingDirectory: result.workingDirectory,
                  open: input.open,
                },
                signal,
              )
              .catch(() => undefined);
          return toJsonValue(result);
        },
        forkSession: async (input) => {
          const destinationWorkingDirectory =
            input.destinationWorkingDirectory ?? location.workingDirectory;
          if (Option.isNone(artifactStorage)) throw new Error("Artifact storage is unavailable");
          const result = await run(
            Effect.scoped(
              projectSessionAgentPolicy.assertCanFork(sessionId).pipe(
                Effect.andThen(
                  projectSessionContinuations.fork({
                    target: { sessionId, workingDirectory: location.workingDirectory },
                    entryId: input.entryId,
                    purpose: "delegated",
                    destinationWorkingDirectory,
                    resolveSource: input.resolveSource,
                    title: input.title,
                    prompt: input.prompt,
                  }),
                ),
                Effect.provideService(ArtifactStorage, artifactStorage.value),
              ),
            ),
          );
          await run(
            Effect.scoped(
              Effect.gen(function* () {
                const destination = (yield* projectSessionLocations.locations()).find(
                  (candidate) =>
                    candidate.workingDirectory === destinationWorkingDirectory &&
                    candidate.projectPath === location.projectPath,
                );
                if (!destination)
                  return yield* compositionError(
                    "fork",
                    "Destination Working Directory unavailable",
                  );
                yield* projectSessionOperations.acquireTarget(destination, result.sessionId, false);
              }),
            ),
          );
          if (input.title)
            await run(
              Effect.scoped(
                projectSessionOperations.rename(
                  {
                    sessionId: result.sessionId,
                    workingDirectory: destinationWorkingDirectory,
                  },
                  input.title,
                ),
              ),
            );
          if (input.prompt)
            await run(
              Effect.scoped(
                sessionChats.deliver(
                  {
                    sessionId: result.sessionId,
                    text: input.prompt,
                    attachments: [],
                    renderUserMessageAsMarkdown: false,
                  },
                  "prompt",
                ),
              ),
            );
          if (input.open)
            void runtimeIntegrations
              .requestApplicationControl(
                {
                  _tag: "PresentForkSession",
                  sourceSessionId: sessionId,
                  forkSessionId: result.sessionId,
                  workingDirectory: destinationWorkingDirectory,
                },
                new AbortController().signal,
              )
              .catch(() => undefined);
          return toJsonValue({
            ok: true,
            sessionId: result.sessionId,
            open: input.open,
            sourceResolved: input.resolveSource,
          });
        },
        pendingMessages: (targetSessionId, signal) =>
          run(
            Effect.scoped(
              Effect.gen(function* () {
                const target = yield* sessionChats
                  .acquireQueueOwner(targetSessionId)
                  .pipe(Effect.mapError((cause) => compositionError("pendingMessages", cause)));
                if (target.profile !== "ProjectSession")
                  return yield* compositionError(
                    "pendingMessages",
                    "The target is not a Project Session",
                  );
                return yield* target
                  .pendingMessages()
                  .pipe(Effect.mapError((cause) => compositionError("pendingMessages", cause)));
              }),
            ),
            { signal },
          ),
        reorderPendingMessage: (targetSessionId, reorder, signal) =>
          run(
            Effect.scoped(
              Effect.gen(function* () {
                const target = yield* sessionChats
                  .acquireQueueOwner(targetSessionId)
                  .pipe(Effect.mapError((cause) => compositionError("reorderPending", cause)));
                if (target.profile !== "ProjectSession")
                  return yield* compositionError(
                    "reorderPending",
                    "The target is not a Project Session",
                  );
                return yield* target
                  .reorderPendingMessage(reorder)
                  .pipe(Effect.mapError((cause) => compositionError("reorderPending", cause)));
              }),
            ),
            { signal },
          ),
        mergeSession:
          projectSettings?.worktreeLanding === "pull-request"
            ? undefined
            : async (targetSessionId, signal) => {
                const target = await run(worktreeOperationTarget(targetSessionId), { signal });
                if (
                  Option.isNone(landingCoordinator) ||
                  Option.isNone(landingAgent) ||
                  Option.isNone(landingCompletion)
                )
                  throw new Error("Managed Worktree landing is unavailable");
                return toJsonValue(
                  await run(
                    Effect.scoped(
                      worktreeMerges
                        .merge({
                          sessionId: target.sessionId,
                          workspacePath: target.location.workingDirectory,
                          callerSessionId: sessionId,
                        })
                        .pipe(
                          Effect.provideService(
                            WorktreeLandingCoordinator,
                            landingCoordinator.value,
                          ),
                          Effect.provideService(WorktreeLandingAgent, landingAgent.value),
                          Effect.provideService(WorktreeLandingCompletion, landingCompletion.value),
                        ),
                    ),
                    { signal },
                  ),
                );
              },
        // A side chat is read-only and uses its parent's identity.
        rebaseSession: sideChatSessionId
          ? undefined
          : async (signal) => {
              const target = await run(worktreeOperationTarget(), { signal });
              if (Option.isNone(landingCoordinator))
                throw new Error("Managed Worktree rebase is unavailable");
              return toJsonValue(
                await run(
                  worktreeMerges
                    .rebase({
                      sessionId: target.sessionId,
                      workspacePath: target.location.workingDirectory,
                    })
                    .pipe(
                      Effect.provideService(WorktreeLandingCoordinator, landingCoordinator.value),
                    ),
                  { signal },
                ),
              );
            },
        discardSession: async (targetSessionId, keepBranch, signal) => {
          const target = await run(worktreeOperationTarget(targetSessionId), { signal });
          await run(managedWorktrees.discard(target.location.workingDirectory, keepBranch), {
            signal,
          });
          return toJsonValue({
            ok: true,
            command: "worktrees.discard",
            sessionId: target.sessionId,
            workingDirectory: target.location.workingDirectory,
            keepBranch,
          });
        },
        routeFamilyMessage: sideChatSessionId
          ? undefined
          : (command, untrustedInput, signal, senderContext, sourceEntryId) =>
              run(
                Effect.scoped(
                  Schema.decodeUnknownEffect(sessionFamilyMessaging.FamilyMessageInput)(
                    untrustedInput,
                  ).pipe(
                    Effect.mapError((cause) => compositionError("familyMessage", cause)),
                    Effect.tap((input) => describeMessageReferences(input.messageRefs ?? [])),
                    Effect.flatMap((input) =>
                      sessionFamilyMessaging.route(
                        { sessionId, location, sourceEntryId },
                        command,
                        input,
                        senderContext,
                      ),
                    ),
                  ),
                ),
                { signal },
              ),
        invokeAppControl: async (command, input, signal, sourceEntryId, toolCallId) => {
          if (command === "sessions.send")
            input = {
              ...input,
              sessionId: await run(
                sessionReferences.messageTarget(
                  Schema.decodeUnknownSync(
                    Schema.Struct({ sessionId: Schema.optionalKey(Schema.String) }),
                  )(input).sessionId,
                  sideChatSessionId ?? sessionId,
                ),
                { signal },
              ),
            };
          else if (
            command !== "sessions.compact" &&
            command !== "sessions.tool-prune" &&
            (backendAgentControl.handles(command) || command === "sessions.open") &&
            Schema.is(Schema.String)(input.sessionId)
          )
            input = {
              ...input,
              sessionId: await run(
                input.sessionId === "parent" && sideChatSessionId
                  ? Effect.succeed(sessionId)
                  : sessionReferences.resolve(input.sessionId, sessionId),
                {
                  signal,
                },
              ),
            };
          await run(
            Effect.scoped(validateMessageReferenceControl({ name: command, arguments: input })),
            { signal },
          );
          const invocation = await run(
            forwardTaskInputControl(sessionId, { name: command, arguments: input }),
            { signal },
          );
          const result = !backendAgentControl.handles(command)
            ? undefined
            : await run(
                Effect.scoped(
                  Effect.gen(function* () {
                    const summary = yield* sessions.catalogEntry(
                      {
                        workingDirectory: location.workingDirectory,
                        sessionDirectory: location.sessionDirectory,
                      },
                      sessionId,
                    );
                    // A side chat can have fewer tools than its parent, whose identity it uses.
                    const checks =
                      sideChatSessionId || !requestsCheck(invocation.arguments)
                        ? undefined
                        : yield* commandDirectory(sessionId, location.workingDirectory);
                    return yield* backendAgentControl.invoke(command, invocation.arguments, {
                      kind: "project-session",
                      sourceEntryId,
                      toolCallId,
                      sessionId:
                        sideChatSessionId &&
                        (command === "sessions.send" ||
                          command === "sessions.reply" ||
                          command === "sessions.thread" ||
                          command === "sessions.close-thread" ||
                          command === "sessions.set-model" ||
                          command === "sessions.abort")
                          ? sideChatSessionId
                          : sessionId,
                      title: sideChatSessionId
                        ? `Side chat of ${summary?.title ?? sessionId}`
                        : (summary?.title ?? `Project Session ${sessionId}`),
                      projectPath: location.projectPath,
                      projectName: location.projectName,
                      workingDirectory: location.workingDirectory,
                      ...(checks === undefined ? null : { commandDirectory: checks }),
                    });
                  }),
                ),
                { signal },
              );
          if (result !== undefined) return result;
          return runtimeIntegrations.requestApplicationControl(
            {
              _tag: "InvokeAppControl",
              command,
              input: Schema.decodeUnknownSync(jsonObjectSchema)(invocation.arguments),
            },
            signal,
            await run(
              sessions.executingTurnIds({
                sessionId: sideChatSessionId ?? sessionId,
                workingDirectory: location.workingDirectory,
                sessionDirectory: sideChatDirectory ?? location.sessionDirectory,
              }),
              { signal },
            ),
          );
        },
      },
      sessionTitleChanged: (targetSessionId, title) =>
        run(
          Effect.gen(function* () {
            const records = yield* worktrees.records();
            const projectPath =
              records.find((record) => record.worktreePath === location.workingDirectory)
                ?.projectPath ?? location.workingDirectory;
            yield* catalogs.publish({
              _tag: "ProjectSessionTitleChanged",
              sessionId: targetSessionId,
              projectPath,
              title,
            });
          }),
        ),
      worktreeLandingControl: location.managedWorktree
        ? {
            // Only the family root can declare, for the work of the whole family.
            reportReadiness:
              !isChild &&
              projectSettings?.worktreeLanding !== "pull-request" &&
              Option.isSome(landingCoordinator)
                ? (readiness: MergeReadiness) =>
                    run(
                      autoMergeReadiness
                        .report(
                          {
                            sessionId,
                            workingDirectory: location.workingDirectory,
                            sessionDirectory: location.sessionDirectory,
                          },
                          readiness,
                        )
                        .pipe(
                          Effect.provideService(
                            WorktreeLandingCoordinator,
                            landingCoordinator.value,
                          ),
                        ),
                    )
                : undefined,
            proposeSquashMessage: (message) =>
              run(
                worktrees.proposeSquashMessage({
                  workspacePath: location.workingDirectory,
                  ...message,
                }),
              ),
          }
        : undefined,
      // A side chat shares its session's ID but not the role that the user gave the session.
      mergeQueueControl:
        !sideChatSessionId &&
        projectSettings?.worktreeLanding !== "pull-request" &&
        Option.isSome(landingCoordinator) &&
        Option.isSome(landingAgent) &&
        Option.isSome(mergeQueueStorage)
          ? makeMergeQueueControl({ sessionId, projectPath: location.projectPath }, (effect) =>
              run(
                effect.pipe(
                  Effect.provideService(WorktreeLandingCoordinator, landingCoordinator.value),
                  Effect.provideService(WorktreeLandingAgent, landingAgent.value),
                  Effect.provideService(MergeQueueStorage, mergeQueueStorage.value),
                ),
              ),
            )
          : undefined,
      browserControl: Option.isSome(browser)
        ? {
            enter: (signal) =>
              run(
                browser.value.enterProjectBrowser(
                  sessionId,
                  location.workingDirectory,
                  browserHomeUrl(
                    application
                      .snapshot()
                      .projects.find((project) => project.path === location.projectPath)?.settings
                      ?.browserDefaultUrl,
                    application.snapshot().browserHomeUrl,
                  ),
                ),
                { signal },
              ),
            cdp: (method, params, signal, timeoutMs) =>
              run(
                browser.value.sendProjectCdp(
                  sessionId,
                  location.workingDirectory,
                  method,
                  params,
                  timeoutMs,
                ),
                { signal },
              ),
            events: (methods, limit, clear, signal) =>
              run(
                browser.value.takeProjectCdpEvents(
                  sessionId,
                  location.workingDirectory,
                  methods,
                  limit,
                  clear,
                ),
                { signal },
              ),
          }
        : undefined,
      vscodeControl: makeVscodeControl({
        request: async (command, input, signal) => {
          if (Option.isNone(vscode)) throw new Error("VS Code is unavailable in this host");
          return runtimeIntegrations.requestApplicationControl(
            { _tag: "InvokeAppControl", command, input },
            signal,
          );
        },
        runScript: async (source, input, signal) => {
          if (Option.isNone(vscode)) throw new Error("VS Code is unavailable in this host");
          return run(vscode.value.runProjectScript(location.workingDirectory, source, input), {
            signal,
          });
        },
      }),
    },
  };
  return runtimeOptions;
});
