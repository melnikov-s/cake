import type { AutomationNotes } from "../../services/storage/AutomationNotes";
import { isAppearanceControl } from "../../contracts/application/cake-settings-schema";
import { canonicalBrowserFavorites } from "../../contracts/browser/browser-preferences";
import { compareSessionPurposes } from "../../utils/session-summary-order";
import { sessionPurpose } from "../../contracts/project-sessions/session-purpose";
import {
  Clock,
  Effect,
  Option,
  Result,
  Schema,
  Struct,
  type Scope,
  type FileSystem,
  type Path,
} from "effect";
import type { HttpClient } from "effect/http";
import type { ChildProcessSpawner } from "effect/process";
import * as artifactCommands from "../artifacts/artifactCommands";
import * as widgetAttachments from "../widgets/widgetAttachments";
import { widgetAttachmentContracts } from "../../contracts/widgets/widget-attachment";
import { widgetOfAddress } from "../../contracts/widgets/widget-address";
import {
  ArtifactCakeCallInput,
  ArtifactCommandDiscoveryInput,
} from "../../contracts/artifacts/global-artifact-control";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
  isCakeChatSideChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import {
  projectChatSessionId,
  projectLocation,
  resolve as resolveChat,
} from "../cake-chats/cakeChatLocations";
import { launchWorkflowRoster } from "./launchWorkflowRoster";
import { CakeChatConfiguration } from "../../services/cake-chats/CakeChatConfiguration";
import * as chatMetadata from "../cake-chats/cakeChatMetadata";
import * as chatTargets from "../cake-chats/cakeChatTargets";
import * as discussionSessions from "../discussion-sessions/discussionSessions";
import * as discussionSessionReferences from "../discussion-sessions/discussionSessionReferences";
import { isBackendAgentSetting } from "../../contracts/application/agent-settings-tools";
import { AgentSettingsInvocation } from "../../contracts/application/agent-settings-schema";
import {
  BackendAgentInvocation,
  backendAgentCommands,
} from "../../contracts/application/backend-agent-control";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import type {
  ProjectSessionLocation,
  ProjectSessionSummary,
} from "../../contracts/project-sessions/project-session-data";
import { sessionLink } from "../../contracts/conversations/message-reference";
import type { TurnStop } from "../../contracts/conversations/turn-stop";
import { ApplicationState } from "../../services/storage/ApplicationState";
import type { ModelPresetPrompts } from "../../services/storage/ModelPresetPrompts";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  familyMember,
  familyMemberIds,
  landingHoldReason,
} from "../../contracts/session-families/session-family-document";
import { SessionCoordination } from "../../services/session-catalogs/SessionCoordination";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { sessionOrigin } from "../../services/integrations/history";
import { resolveIntegrationModel } from "../model-preferences/integration-models";
import { cakeModelCatalog, resolveCakeModelSelection } from "../model-presets/cake-model-selection";
import * as automationControl from "../automations/automationControl";
import {
  defaultProjectSettings,
  type ProjectSettings,
} from "../../contracts/application/application-data";
import { readProjectIconFile, summarizeProjectIconSettings } from "../projects/projectIconFile";
import * as agentSettings from "./agentSettings";
import type { ResourceMonitors } from "./resourceUse";
import * as pendingReports from "../conversations/pendingReports";
import * as noticeDeliveryRecovery from "../session-families/noticeDeliveryRecovery";
import * as agentSessionMessaging from "./agentSessionMessaging";
import * as scheduledMessageControl from "../scheduled-messages/scheduledMessageControl";
import * as agentActionNotices from "./agentActionNotices";
import { AgentControlError } from "./agentSettings";
import * as metadata from "../project-sessions/projectSessionMetadata";
import { resolutionNamespace } from "../project-sessions/projectSessionResolution";
import { currentMergeWaits } from "../triggers/mergeWaits";
import type { WatchedSession } from "../../contracts/triggers/trigger-data";
import * as sessionReferences from "../project-sessions/sessionReferences";
import * as projectSessions from "../project-sessions/projectSessionOperations";
import * as agentSessionResolution from "../project-sessions/agentSessionResolution";
import * as sessionCompaction from "../project-sessions/sessionCompaction";
import { searchDiagnostics } from "../diagnostics/searchDiagnostics";
import * as projects from "../projects/projects";
import * as projectTodos from "../projects/projectTodos";
import type { TriggerServices } from "../triggers/agentConditions";
import { whileSwitchHeld } from "../worktrees/autoMergeReadiness";
import * as fastTrack from "../worktrees/fastTrack";
import { projectMergeModelProblem } from "../worktrees/mergeQueueModel";
import { batchStartOf, hasMergeQueue, managedSettingsProblem } from "../worktrees/mergeQueuePolicy";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import type { acquireOptions } from "../project-sessions/projectSessionRuntime";
import * as sessionChats from "../conversations/sessionChats";
import * as sessionTranscripts from "../conversations/sessionTranscripts";
import { toJsonValue } from "../../utils/to-json-value";
import { agentListLabel, agentListPage } from "../../contracts/agent/agent-list-data";
import type { AgentSessionStatus } from "../../contracts/project-sessions/agent-session-list";
import { currentSessionOutcome } from "../../contracts/project-sessions/session-reporting";
import {
  handlesGlobalArtifactCommand,
  invokeGlobalArtifactCommand,
} from "../artifacts/globalArtifacts";

export interface AgentControlCaller {
  /** A widget reaches what global Cake Chat reaches. It has an address, but no conversation. */
  readonly kind: "project-session" | "cake-chat" | "widget";
  /** Trusted runtime tool-call origin, never a model-supplied argument. */
  readonly sourceEntryId?: string;
  readonly toolCallId?: string;
  readonly sessionId: string;
  readonly title: string;
  readonly projectName?: string;
  readonly projectPath?: string;
  readonly workingDirectory?: string;
  /** Where the caller's own agent can run commands. Absent if it can't, or if another one asks. */
  readonly commandDirectory?: string;
}

export const handles = (command: string) =>
  backendAgentCommands.has(command) ||
  isBackendAgentSetting(command) ||
  handlesGlobalArtifactCommand(command) ||
  widgetAttachmentContracts.some((entry) => entry.command === command);

export type AgentControlServices =
  | AutomationNotes
  | ResourceMonitors
  | TriggerServices
  | ModelPresetPrompts
  | Effect.Services<ReturnType<typeof acquireOptions>>
  | Effect.Services<ReturnType<typeof invokeGlobalArtifactCommand>>
  | FileSystem.FileSystem
  | Path.Path
  | HttpClient.HttpClient
  | ChildProcessSpawner.ChildProcessSpawner;

const labels = Effect.fn("AgentControl.labels")(function* () {
  const state = (yield* ApplicationState).snapshot();
  return [
    ...state.globalSessionLabels.map((label) => ({ ...label, scope: "global" as const })),
    ...state.projects.flatMap((project) =>
      (project.workflow?.labels ?? []).map((label) => ({
        ...label,
        scope: "project" as const,
        projectPath: project.path,
      })),
    ),
  ];
});

type AgentSessionSummary = ProjectSessionSummary & {
  readonly location?: ProjectSessionLocation;
};

const sessionOutcome = (session: AgentSessionSummary) =>
  currentSessionOutcome(
    session.latestTurnOutcome,
    session.cakeChatLaunch?.lastReport?.status,
    session.running || session.waitingForBackground === true || session.recoveryIssue !== undefined,
  );

function sessionListStatus(
  session: AgentSessionSummary,
  waits: ReadonlyMap<string, WatchedSession>,
): AgentSessionStatus {
  if (session.resolved) return "resolved";
  if (session.running) return "running";
  if (session.waitingForBackground) return "waiting-for-background";
  if (session.recoveryIssue) return "needs-you";
  if (waits.has(session.sessionId)) return "waiting-for-session";
  const outcome = sessionOutcome(session);
  if (outcome === "blocked") return "needs-you";
  if (outcome === "failed" || outcome === "interrupted" || outcome === "stopped") return outcome;
  if (outcome === "completed") return "done";
  return session.unread ? "unread" : "idle";
}

const lookupSession = Effect.fn("AgentControl.lookupSession")(function* (sessionId: string) {
  return yield* metadata
    .lookupWithLocation({ sessionId })
    .pipe(Effect.map(({ session, location }): AgentSessionSummary => ({ ...session, location })));
});

/** Keep a stop reason short and literal. Do not publish references, identifiers or control text. */
function safeStopText(text: string | undefined, maxLength: number) {
  const value = text?.trim();
  if (
    !value ||
    value.length > maxLength ||
    /[\p{Cc}\p{Cf}]|cake:\/\/|project-chat:|:side-chat:|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/iu.test(
      value,
    )
  )
    return undefined;
  return value;
}

const projectSessionStop = Effect.fn("AgentControl.projectSessionStop")(function* (
  location: ProjectSessionLocation,
  caller: AgentControlCaller | undefined,
  reason: string | undefined,
): Effect.fn.Return<
  TurnStop,
  never,
  ApplicationState | ProjectAccess | CakeSessionRuntimes | Scope.Scope
> {
  const unattributed = { by: "unattributed" } as const;
  if (!caller) return unattributed;
  const access = yield* ProjectAccess;
  if (!(yield* access.isAllowed(location.workingDirectory))) return unattributed;
  const project = (yield* ApplicationState)
    .snapshot()
    .projects.find((project) => project.path === location.projectPath);
  if (!project) return unattributed;
  let title: string | undefined;
  if (caller.kind === "widget") title = caller.title;
  else if (caller.kind === "cake-chat") {
    if (caller.sessionId === projectChatSessionId(project.path)) {
      if (!(yield* access.isAllowed(project.path))) return unattributed;
      title = `${project.name} / Project Chat`;
    } else if (caller.sessionId === CAKE_CHAT_SESSION_ID) {
      title = "Cake Chat";
    }
  } else if (caller.projectPath === project.path) {
    // Check the already assembled caller; do not open a guessed ID or attribute a
    // private runtime (including a Side Chat) to its visible parent.
    const source = yield* (yield* CakeSessionRuntimes)
      .acquireSession(caller.sessionId)
      .pipe(Effect.option);
    if (
      Option.isSome(source) &&
      source.value.profile === "ProjectSession" &&
      caller.workingDirectory &&
      (yield* access.isAllowed(caller.workingDirectory))
    )
      title = caller.title.includes(caller.sessionId) ? undefined : caller.title;
  }
  const safeTitle = safeStopText(title, 500);
  if (!safeTitle) return unattributed;
  const safeReason = safeStopText(reason, 160);
  const stop = {
    by: "conversation" as const,
    source: { title: safeTitle, href: sessionLink(caller.sessionId) },
  };
  return safeReason ? { ...stop, reason: safeReason } : stop;
});

/** Undefined means a genuinely window/device-owned operation. Errors never fall back to a renderer. */
export const invoke: (
  command: string,
  input: JsonValue,
  caller?: AgentControlCaller,
  windowConnectionId?: number,
) => Effect.Effect<JsonValue | undefined, AgentControlError, AgentControlServices | Scope.Scope> =
  Effect.fn("AgentControl.invoke")(
    function* (command, input, caller, windowConnectionId) {
      yield* Effect.annotateCurrentSpan({ command, sessionId: caller?.sessionId });
      if (widgetAttachmentContracts.some((entry) => entry.command === command))
        return yield* widgetAttachments.invoke(command, input);
      if (command === "artifacts.commands") {
        const parsed = yield* Schema.decodeUnknownEffect(ArtifactCommandDiscoveryInput)(input, {
          onExcessProperty: "error",
        });
        return yield* artifactCommands.describe(parsed.command);
      }
      if (command === "artifacts.command") {
        const parsed = yield* Schema.decodeUnknownEffect(ArtifactCakeCallInput)(input, {
          onExcessProperty: "error",
        });
        // A widget that calls this stays itself, whichever artifact it names.
        const widget = caller?.kind === "widget" ? widgetOfAddress(caller.sessionId) : undefined;
        return yield* artifactCommands.invoke(parsed.command, parsed.input, {
          artifactId: widget ?? parsed.lineageId,
          ...(caller && widget === undefined
            ? { callingSessionId: caller.sessionId, byAgent: true }
            : null),
          ...(windowConnectionId === undefined ? null : { windowConnectionId }),
        });
      }
      if (handlesGlobalArtifactCommand(command))
        return yield* invokeGlobalArtifactCommand(
          command,
          input,
          // A widget publishes under its own address. Everywhere else this means a real session.
          caller?.kind === "widget" && command !== "artifacts.runtime.publish"
            ? undefined
            : caller?.sessionId,
          windowConnectionId,
        );
      if (isBackendAgentSetting(command))
        return yield* agentSettings.invoke(
          yield* Schema.decodeUnknownEffect(AgentSettingsInvocation)(
            { name: command, arguments: input },
            { onExcessProperty: "error" },
          ),
          caller,
        );
      if (!backendAgentCommands.has(command)) return undefined;
      const invocation = yield* Schema.decodeUnknownEffect(BackendAgentInvocation)(
        { name: command, arguments: input },
        command === "sessions.list" ? { onExcessProperty: "error" } : undefined,
      );
      const fail = (error: string) => toJsonValue({ ok: false, command, error });
      switch (invocation.name) {
        case "automations.list":
        case "automations.inspect":
        case "automations.read-task":
        case "automations.create":
        case "automations.update":
        case "automations.activate":
        case "automations.pause":
        case "automations.archive":
        case "automations.trigger":
        case "automations.history":
        case "automations.cancel-run":
        case "automations.cancel-queued":
        case "automations.notes":
        case "automations.read-note":
          return yield* automationControl.invoke(
            invocation.name,
            input,
            caller?.sessionId,
            caller?.commandDirectory,
          );
        case "diagnostics.search": {
          const result = yield* searchDiagnostics(invocation.arguments).pipe(Effect.result);
          return Result.isFailure(result)
            ? fail(result.failure.message)
            : toJsonValue({ ok: true, command, value: result.success });
        }
        case "projects.list":
          return toJsonValue({
            ok: true,
            command,
            ...(yield* projects.listForAgent(invocation.arguments)),
          });
        case "projects.info":
          return toJsonValue({
            ok: true,
            command,
            ...(yield* projects.infoForAgent(invocation.arguments)),
          });
        case "project.settings.get":
        case "project.settings.update":
        case "projects.settings.get":
        case "projects.settings.update": {
          const owner = yield* ApplicationState;
          const projectPath =
            "projectPath" in invocation.arguments
              ? invocation.arguments.projectPath
              : caller?.projectPath;
          // A Project Chat names its Project explicitly but may only target its own registered root.
          if (
            "projectPath" in invocation.arguments &&
            caller?.projectPath !== undefined &&
            invocation.arguments.projectPath !== caller.projectPath
          )
            return fail(
              "A Project Chat can only read or update its own registered Project's settings.",
            );
          const project = owner.snapshot().projects.find((project) => project.path === projectPath);
          if (!project) return fail("Cake could not find that Project.");
          const changes =
            "changes" in invocation.arguments ? invocation.arguments.changes : undefined;
          if (changes && !(yield* (yield* ProjectAccess).isAllowed(project.path)))
            return fail("Project path was not selected by the user");
          let settingsChanges: Partial<ProjectSettings> | undefined;
          if (changes) {
            const { iconPath, browserFavorites, mergeQueueModel, ...plain } = changes;
            const rest = {
              ...plain,
              ...(mergeQueueModel && { mergeQueueModel }),
              ...(browserFavorites && {
                browserFavorites: canonicalBrowserFavorites(browserFavorites),
              }),
            };
            if (iconPath === undefined) settingsChanges = rest;
            else {
              const icon = yield* readProjectIconFile(iconPath).pipe(Effect.result);
              if (Result.isFailure(icon)) return fail(icon.failure);
              settingsChanges = { ...rest, icon: icon.success };
            }
          }
          if (settingsChanges) {
            // A merge that is just moving the target finishes under the settings that allowed it.
            const saved = yield* whileSwitchHeld(
              [project.path],
              owner.transact((current) => {
                const latest = current.projects.find((item) => item.path === project.path);
                const saved = latest?.settings ?? defaultProjectSettings();
                const settings = {
                  ...(changes?.mergeQueueModel === null
                    ? Struct.omit(saved, ["mergeQueueModel"])
                    : saved),
                  ...settingsChanges,
                };
                const problem =
                  managedSettingsProblem(latest, settings, "agent") ??
                  projectMergeModelProblem(latest, settings, current);
                return problem
                  ? Effect.fail(new AgentControlError({ message: problem }))
                  : Effect.succeed({
                      ...current,
                      projects: current.projects.map((item) =>
                        item.path === project.path ? { ...item, settings } : item,
                      ),
                    });
              }),
            ).pipe(Effect.result);
            if (Result.isFailure(saved)) return fail(saved.failure.message);
          }
          const current = owner.snapshot().projects.find((item) => item.path === project.path);
          return toJsonValue({
            ok: true,
            command,
            scope: "project",
            projectPath: project.path,
            ...(hasMergeQueue(current) ? { mergeBatchStart: batchStartOf(current) } : null),
            ...(project.mergeManagerSessionId
              ? { mergeManagerSessionId: project.mergeManagerSessionId }
              : null),
            settings: {
              mergeQueueModel: null,
              ...summarizeProjectIconSettings({
                browserDefaultUrl: "",
                browserFavorites: [],
                ...(current?.settings ?? defaultProjectSettings()),
              }),
            },
          });
        }
        case "session-labels.list": {
          const input = invocation.arguments;
          const query = input.query?.toLowerCase();
          const selected = (yield* labels()).filter(
            (label) =>
              (!input.projectPath ||
                label.scope === "global" ||
                label.projectPath === input.projectPath) &&
              (!query || label.name.toLowerCase().includes(query)),
          );
          const { items, ...page } = agentListPage(selected, input);
          return toJsonValue({ ok: true, command, ...page, labels: items });
        }
        case "sessions.list-family": {
          if (caller?.kind !== "project-session")
            return fail("Listing a Session Family requires a calling Project Session.");
          const family = yield* (yield* SessionFamilyStorage).familyForMember(caller.sessionId);
          if (!family)
            return fail("The calling Project Session does not belong to a Session Family.");
          const summaries = yield* Effect.forEach(familyMemberIds(family), (sessionId) =>
            metadata.lookup({ sessionId }),
          );
          const waits = yield* currentMergeWaits();
          const query = invocation.arguments.query?.toLowerCase();
          const selected = summaries.filter(
            (session) => !query || session.title.toLowerCase().includes(query),
          );
          const { items, ...page } = agentListPage(selected, invocation.arguments);
          return toJsonValue({
            ok: true,
            command,
            ...page,
            familyId: family.familyId,
            rootSessionId: family.parentSessionId,
            currentSessionId: caller.sessionId,
            sessions: items.map((session) => ({
              sessionId: session.sessionId,
              title: agentListLabel(session.title),
              status: sessionListStatus(session, waits),
              ...(session.familyParentSessionId
                ? { familyParentSessionId: session.familyParentSessionId }
                : null),
            })),
          });
        }
        case "sessions.set-labels": {
          const sessionId = yield* sessionReferences.resolve(
            invocation.arguments.sessionId,
            caller?.sessionId,
          );
          const target = yield* lookupSession(sessionId);
          const available = yield* labels();
          const selected = invocation.arguments.labelIds.flatMap((id) => {
            const label = available.find((item) => item.id === id);
            return label ? [label] : [];
          });
          if (selected.length !== invocation.arguments.labelIds.length)
            return fail("Cake could not find a selected session label.");
          if (
            selected.some(
              (label) => label.scope === "project" && label.projectPath !== target.projectPath,
            )
          )
            return fail("A selected label belongs to a different Project.");
          if (target.resolved) return fail("Only active sessions can have their labels changed.");
          yield* projects.setWorkflowSessionLabels({
            projectPath: target.projectPath,
            sessionId,
            workingDirectory: target.workingDirectory,
            labelIds: invocation.arguments.labelIds,
          });
          return toJsonValue({
            ok: true,
            command,
            target: { workspacePath: target.workingDirectory, sessionId },
            labels: selected,
          });
        }
        case "sessions.set-landing-hold": {
          if (
            caller?.kind !== "cake-chat" ||
            !caller.projectPath ||
            caller.sessionId !== projectChatSessionId(caller.projectPath)
          )
            return fail("Only the owning Project Chat can hold or release a session's landing.");
          const { reason } = invocation.arguments;
          const sessionId = yield* sessionReferences.resolve(
            invocation.arguments.sessionId,
            caller.sessionId,
          );
          const storage = yield* SessionFamilyStorage;
          if (reason === null) {
            const released = yield* storage.releaseLanding(sessionId, caller.sessionId);
            return released
              ? toJsonValue({ ok: true, command, sessionId, landingHold: null, ...released })
              : fail(
                  "This Project Chat has no landing hold on that session that can end now. An agent review hold ends after the session delivered its result.",
                );
          }
          // A merge that is just happening is finished first.
          const problem = yield* whileSwitchHeld(
            [caller.projectPath],
            storage.holdLanding(sessionId, caller.sessionId, reason),
          );
          if (problem !== undefined) return fail(problem);
          yield* projectTodos.settleHeldResult(sessionId);
          return toJsonValue({ ok: true, command, sessionId, landingHold: { reason } });
        }
        case "sessions.set-fast-track": {
          if (
            caller?.kind !== "cake-chat" ||
            !caller.projectPath ||
            caller.sessionId !== projectChatSessionId(caller.projectPath)
          )
            return fail("Only the owning Project Chat can decide how a session's work lands.");
          const { enabled } = invocation.arguments;
          const sessionId = yield* sessionReferences.resolve(
            invocation.arguments.sessionId,
            caller.sessionId,
          );
          const { problem } = yield* fastTrack.choose(
            { projectPath: caller.projectPath, sessionId, enabled },
            Effect.undefined,
          );
          if (problem !== undefined) return fail(`Nothing changed. ${problem}`);
          const hold = landingHoldReason(yield* (yield* SessionFamilyStorage).state(), sessionId);
          return toJsonValue({
            ok: true,
            command,
            sessionId,
            fastTrack: enabled,
            ...(hold === undefined ? null : { landingHold: { reason: hold } }),
          });
        }
        case "sessions.set-purpose": {
          const sessionId = yield* sessionReferences.resolve(
            invocation.arguments.sessionId,
            caller?.sessionId,
          );
          if (isCakeChatSessionId(sessionId) || isCakeChatSideChatId(sessionId))
            return fail(
              "Only Project Sessions have a User/Delegated purpose; permanent chats and Side Chats do not.",
            );
          return toJsonValue(
            yield* projectSessions.setPurpose(
              { sessionId },
              invocation.arguments.purpose,
              caller
                ? { kind: caller.kind, sessionId: caller.sessionId, title: caller.title }
                : { kind: "user" },
              invocation.arguments.resultDelivery,
            ),
          );
        }
        case "sessions.resolve": {
          // Coordinators, widgets, or an artifact the user is operating in a window. Ordinary
          // Project Sessions have no lifecycle authority over sessions.
          if (
            caller?.kind !== "cake-chat" &&
            caller?.kind !== "widget" &&
            windowConnectionId === undefined
          )
            return fail(
              "Only Cake Chat, Project Chat or a widget can resolve or restore sessions.",
            );
          const { resolved } = invocation.arguments;
          const { changed, failures, cleanupFailures } = yield* agentSessionResolution.setResolved(
            invocation.arguments,
            {
              ...(caller ? { callingSessionId: caller.sessionId } : null),
              ...(caller?.projectPath ? { projectPath: caller.projectPath } : null),
            },
          );
          if (!changed.length)
            return toJsonValue({
              ok: false,
              command,
              sessionCount: 0,
              failures,
              error: failures.map(({ sessionId, reason }) => `${sessionId}: ${reason}`).join("; "),
            });
          return toJsonValue({
            ok: true,
            command,
            targets: changed.map((sessionId) => ({ kind: "project", sessionId })),
            resolved,
            sessionCount: changed.length,
            ...(failures.length ? { failures } : null),
            ...(cleanupFailures.length ? { cleanupFailures } : null),
          });
        }
        case "sessions.list": {
          if (invocation.arguments.projection === "workflow")
            return caller
              ? yield* launchWorkflowRoster(invocation.arguments, caller)
              : fail("The workflow roster requires an actual invoking Cake Chat.");
          const startedAt = yield* Clock.currentTimeMillis;
          const global =
            !caller || caller.kind === "widget" || caller.sessionId === CAKE_CHAT_SESSION_ID;
          const input = invocation.arguments;
          const scope =
            input.projectPath ??
            (global
              ? undefined
              : caller?.kind === "cake-chat"
                ? (yield* ApplicationState)
                    .snapshot()
                    .projects.find(
                      (project) => projectChatSessionId(project.path) === caller.sessionId,
                    )?.path
                : (caller?.projectPath ??
                  (caller ? (yield* lookupSession(caller.sessionId)).projectPath : undefined)));
          if (!global && !scope) return fail("The caller has no registered project scope.");
          const inScope = (projectPath: string) => !scope || projectPath === scope;
          const discovery = yield* sessionReferences
            .discover(scope)
            .pipe(Effect.withSpan("sessions.list.discovery"));
          const discoveredAt = yield* Clock.currentTimeMillis;
          const roster = discovery.roster;
          const listing = yield* metadata.listing(discovery, inScope).pipe(
            Effect.withSpan("sessions.list.summaries", {
              attributes: {
                locations: discovery.locations.length,
                identities: roster.length,
              },
            }),
          );
          const summarizedAt = yield* Clock.currentTimeMillis;
          const waits = yield* currentMergeWaits();
          const projectEntries = listing.sessions
            .filter(
              (session) =>
                !session.resolved &&
                (!input.launchedByCakeChat ||
                  (session.cakeChatLaunch !== undefined &&
                    (caller?.kind !== "cake-chat" ||
                      session.cakeChatLaunch.requesterSessionId === caller.sessionId))),
            )
            .map((session) => ({
              sessionId: session.sessionId,
              purpose: session.purpose ?? "user",
              ...(session.integration
                ? {
                    integration: session.integration,
                    integrationUnavailable: session.integrationUnavailable,
                  }
                : null),
              title: session.title,
              projectName: session.projectName,
              projectPath: session.projectPath,
              modifiedAt: session.modifiedAt,
              status: sessionListStatus(session, waits),
              resolved: session.resolved,
              outcome: waits.has(session.sessionId) ? undefined : sessionOutcome(session),
            }));
          const chatConfiguration = yield* Effect.serviceOption(CakeChatConfiguration);
          const chatEntries =
            Option.isSome(chatConfiguration) && !input.launchedByCakeChat
              ? (yield* chatMetadata
                  .catalog(chatConfiguration.value.location)
                  .pipe(Effect.withSpan("sessions.list.chats"))).map((chat) => ({
                  sessionId: chat.sessionId,
                  purpose: undefined,
                  title: chat.projectPath ? "Project Chat" : chat.title,
                  projectName: chat.projectPath ? chat.title : undefined,
                  projectPath: chat.projectPath,
                  modifiedAt: chat.modifiedAt,
                  status: chat.unread ? ("unread" as const) : ("idle" as const),
                }))
              : [];
          const entries = [...projectEntries, ...chatEntries];
          const selectingAt = yield* Clock.currentTimeMillis;
          const query = input.query?.toLowerCase();
          const selected = entries
            .filter(
              (session) =>
                (!scope || session.projectPath === scope) &&
                (!query || session.title.toLowerCase().includes(query)) &&
                (!input.status || session.status === input.status) &&
                (!input.attentionOnly ||
                  ["needs-you", "failed", "interrupted", "unread"].includes(session.status)),
            )
            .sort(
              (a, b) =>
                compareSessionPurposes(a, b) ||
                b.modifiedAt.localeCompare(a.modifiedAt) ||
                a.sessionId.localeCompare(b.sessionId),
            );
          const { items, ...page } = agentListPage(selected, input);
          const now = yield* Clock.currentTimeMillis;
          const runtimes = yield* CakeSessionRuntimes;
          const listed = yield* Effect.forEach(
            items,
            (item) =>
              Effect.gen(function* () {
                const { sessionId } = item;
                if (listing.contexts.has(sessionId)) return listing.contexts.get(sessionId);
                const location =
                  isCakeChatSessionId(sessionId) && Option.isSome(chatConfiguration)
                    ? yield* resolveChat(chatConfiguration.value.location, sessionId)
                    : listing.routes.get(sessionId);
                return (
                  location &&
                  (yield* runtimes.contextMetadata(
                    { ...location, sessionId },
                    { sessionFile: listing.sessionFiles.get(sessionId) },
                  ))
                );
              }).pipe(
                Effect.catch(() => Effect.succeed(undefined)),
                Effect.withSpan("sessions.list.context"),
                Effect.map((contextMetadata) => ({ ...item, contextMetadata })),
              ),
            { concurrency: 8 },
          );
          // Numeric, request-local diagnostics only: no paths, titles, queries, or transcript data.
          const finishedAt = yield* Clock.currentTimeMillis;
          const log = finishedAt - startedAt < 1_000 ? Effect.logDebug : Effect.logWarning;
          yield* log("Session list timings", {
            scopeAndDiscoveryMs: discoveredAt - startedAt,
            summariesMs: summarizedAt - discoveredAt,
            chatsMs: selectingAt - summarizedAt,
            selectionMs: now - selectingAt,
            contextMs: finishedAt - now,
            locations: discovery.locations.length,
            identities: roster.length,
            matched: selected.length,
            returned: listed.length,
          });
          return toJsonValue({ ok: true, command, ...page, sampledAt: now, sessions: listed });
        }
        case "sessions.reports":
          if (!caller) return fail("Reports require an actual calling Session.");
          return toJsonValue({
            ok: true,
            command,
            ...(yield* pendingReports.list(caller.sessionId, invocation.arguments)),
          });
        case "sessions.reports.read":
          if (!caller) return fail("Reports require an actual calling Session.");
          return toJsonValue({
            ok: true,
            command,
            ...(yield* pendingReports.read(caller.sessionId, invocation.arguments)),
          });
        case "sessions.reports.acknowledge":
          if (!caller) return fail("Reports require an actual calling Session.");
          return toJsonValue({
            ok: true,
            command,
            ...(yield* pendingReports.acknowledge(caller.sessionId, invocation.arguments)),
          });
        case "sessions.deliveries":
          if (!caller) return fail("Delivery recovery requires an actual calling Session.");
          return toJsonValue({
            ok: true,
            command,
            ...(yield* noticeDeliveryRecovery.list(caller.sessionId, invocation.arguments)),
          });
        case "sessions.deliveries.retry":
          if (!caller) return fail("Delivery recovery requires an actual calling Session.");
          return toJsonValue({
            ok: true,
            command,
            ...(yield* noticeDeliveryRecovery.retry(caller.sessionId, invocation.arguments)),
          });
        case "sessions.compact":
        case "sessions.compact-batch":
        case "sessions.tool-prune": {
          if (!caller) return fail("Compaction requires an actual calling Session.");
          const input = invocation.arguments;
          const results = yield* sessionCompaction.compact(
            "sessionIds" in input ? input.sessionIds : [input.sessionId],
            "instructions" in input ? input.instructions : undefined,
            caller,
            command === "sessions.tool-prune" ? "tools" : "normal",
          );
          return toJsonValue({
            ok: results.every(
              (result) => result.status === "compacted" || result.status === "unchanged",
            ),
            command,
            results,
          });
        }
        case "sessions.send":
        case "sessions.reply":
        case "sessions.thread":
        case "sessions.close-thread":
          if (!caller)
            return fail(
              "Session messaging requires an actual calling Session; artifacts can use chat.prompt with an explicit destination.",
            );
          return yield* (yield* SessionCoordination).withAdmission(
            agentSessionMessaging.invoke(invocation, caller),
          );
        case "sessions.set-model":
        case "sessions.model-switch-status": {
          const sessionId = yield* sessionReferences.resolve(
            invocation.arguments.sessionId,
            caller?.sessionId,
          );
          const sessions = yield* CakeSessionRuntimes;
          if (invocation.name === "sessions.model-switch-status") {
            const current = yield* sessions.acquireSession(sessionId).pipe(Effect.result);
            if (current._tag === "Failure") return fail(current.failure.message);
            return toJsonValue({
              ok: true,
              command,
              sessionId,
              receipt: (yield* current.success.modelSwitchStatus()) ?? null,
            });
          }
          const model = invocation.arguments.model;
          const catalog = cakeModelCatalog((yield* ApplicationState).snapshot());
          const selection = yield* Effect.try(() => resolveCakeModelSelection(model, catalog));
          const configuration = yield* resolveIntegrationModel(selection);
          const current = yield* sessions.acquireSession(sessionId).pipe(Effect.result);
          const handle =
            current._tag === "Success"
              ? current.success
              : isCakeChatSideChatId(sessionId)
                ? yield* discussionSessions.acquireBySessionId(sessionId)
                : isCakeChatSessionId(sessionId)
                  ? yield* chatTargets.acquireAvailable(sessionId)
                  : yield* projectSessions.acquireTarget(
                      yield* metadata.findLocation({ sessionId }),
                      sessionId,
                      false,
                    );
          if (handle.profile === "SubagentSession")
            return fail(
              "Private subagents are single-turn tasks owned by their launcher. Aborting would terminate the task; cancel/relaunch through its owner instead. Nothing was stopped.",
            );
          const snapshot = yield* handle.snapshot();
          if (
            !isCakeChatSessionId(sessionId) &&
            !(yield* (yield* ProjectAccess).isAllowed(snapshot.workspacePath))
          )
            return fail("The target is outside authorized project access; nothing was stopped.");
          if ((selection.integration ?? "pi") !== (snapshot.integration ?? "pi"))
            return fail("A session cannot change integrations. Create a new session instead.");
          if (sessionId === caller?.sessionId && !caller.toolCallId)
            return fail(
              "Self-switch requires a trusted tool-call receipt; use a different session to switch this target. Nothing was stopped.",
            );
          const receipt = yield* handle.switchModel(
            configuration,
            sessionId === caller?.sessionId ? caller.toolCallId : undefined,
          );
          return toJsonValue({ ok: receipt.status !== "failed", command, sessionId, receipt });
        }
        case "sessions.abort": {
          const sessionId = yield* sessionReferences.resolve(
            invocation.arguments.sessionId,
            caller?.sessionId,
          );
          const discussion = isCakeChatSideChatId(sessionId);
          const location =
            !discussion && !isCakeChatSessionId(sessionId)
              ? yield* metadata.findLocation({ sessionId })
              : undefined;
          const handle = location
            ? yield* projectSessions.acquireTarget(location, sessionId, false)
            : discussion
              ? yield* discussionSessions.acquireBySessionId(sessionId)
              : yield* chatTargets.acquireAvailable(sessionId);
          const snapshot = yield* handle.snapshot();
          const waiting =
            location !== undefined &&
            (yield* (yield* CakeSessionRuntimes).currentStatus({ ...location, sessionId }))
              ?.waitingForBackground;
          if (!snapshot.streaming && !waiting)
            return fail("That session is not currently running.");
          const { reason, confirmSharedRun } = invocation.arguments;
          const confirmed = confirmSharedRun === undefined ? null : { confirmSharedRun };
          if (location && handle.profile === "ProjectSession") {
            const stop = yield* projectSessionStop(location, caller, reason);
            yield* sessionChats.abort({ sessionId, stop, ...confirmed });
          } else {
            const stop: TurnStop = caller
              ? { by: "session", sessionId: caller.sessionId, title: caller.title }
              : { by: "user" };
            yield* sessionChats.abort({
              sessionId,
              stop: reason ? { ...stop, reason } : stop,
              ...confirmed,
            });
          }
          return toJsonValue({
            ok: true,
            command,
            target: { sessionId, workspacePath: snapshot.workspacePath },
            status: "stopping",
          });
        }
        case "sessions.schedule":
        case "sessions.scheduled":
        case "sessions.scheduled-info":
        case "sessions.cancel-scheduled":
          if (!caller) return fail("Scheduled messages require an actual calling Session.");
          return yield* scheduledMessageControl.invoke(invocation, caller);
        default: {
          // The target session may be answering another device than the one that asks here.
          if (
            invocation.name === "sessions.cake" &&
            isAppearanceControl(invocation.arguments.command, invocation.arguments.input)
          )
            return fail(
              "Appearance belongs to the device that asks for it. Call this command directly instead of through another session.",
            );
          const sessionId = yield* sessionReferences.resolve(
            invocation.arguments.sessionId,
            caller?.sessionId,
          );
          // Only a permanent chat or a widget learns which sessions permanent chats run on.
          const reader =
            caller?.kind === "widget"
              ? CAKE_CHAT_SESSION_ID
              : caller?.kind === "cake-chat"
                ? caller.sessionId
                : undefined;
          const chatSession =
            invocation.name === "sessions.info" && reader !== undefined
              ? yield* sessionTranscripts.describeChatSession(sessionId, reader)
              : undefined;
          const currentSession = chatSession && {
            currentSessionId: chatSession.sessionId,
            ...chatSession.origin,
          };
          if (isCakeChatSideChatId(sessionId)) {
            const { reference } = yield* discussionSessionReferences.lookup(sessionId);
            if (invocation.name === "sessions.info")
              return toJsonValue({
                ok: true,
                command,
                session: {
                  ...reference,
                  kind: "discussion-session",
                  deepLink: sessionLink(sessionId),
                  workspacePath: reference.executionDirectory,
                  lifecycle: reference.resolved ? "resolved" : "active",
                  ...currentSession,
                },
              });
            const handle = yield* discussionSessions.acquireBySessionId(sessionId);
            const result =
              invocation.name === "sessions.cake"
                ? yield* handle.callCakeOperation(
                    invocation.arguments.command,
                    invocation.arguments.input ?? {},
                  )
                : yield* handle.inspectSession({
                    ...invocation.arguments,
                    kind: yield* Schema.decodeUnknownEffect(
                      Schema.Literals(["context", "usage", "commands"]),
                    )(invocation.name.slice("sessions.".length)),
                  });
            return toJsonValue({
              ok: true,
              command,
              target: { sessionId, workspacePath: reference.executionDirectory },
              result,
            });
          }
          if (isCakeChatSessionId(sessionId)) {
            if (invocation.name === "sessions.info") {
              const configuration = yield* Effect.serviceOption(CakeChatConfiguration);
              if (Option.isNone(configuration))
                return yield* new AgentControlError({
                  message: "Cake Chat metadata is unavailable",
                });
              const project = (yield* ApplicationState)
                .snapshot()
                .projects.find((project) => projectChatSessionId(project.path) === sessionId);
              if (sessionId !== CAKE_CHAT_SESSION_ID && !project)
                return yield* new AgentControlError({ message: "Unknown Project Chat" });
              const location = project
                ? projectLocation(configuration.value.location, project.path)
                : configuration.value.location;
              const runtimes = yield* CakeSessionRuntimes;
              const chat = { ...location, sessionId };
              const status = yield* runtimes.currentStatus(chat);
              const contextMetadata = yield* runtimes
                .contextMetadata(chat)
                .pipe(Effect.orElseSucceed(() => undefined));
              return toJsonValue({
                ok: true,
                command,
                session: {
                  sessionId,
                  kind: "cake-chat",
                  title: project ? "Project Chat" : "Cake Chat",
                  deepLink: sessionLink(sessionId),
                  ...(project ? { projectPath: project.path } : null),
                  workspacePath: location.workingDirectory,
                  ...(contextMetadata ? { contextMetadata } : null),
                  resolved: false,
                  lifecycle: "active",
                  ...currentSession,
                },
                status: status?.streaming ? "running" : "idle",
              });
            }
            const handle = yield* chatTargets.acquireAvailable(sessionId);
            const snapshot = yield* handle.snapshot();
            const target = { sessionId, workspacePath: snapshot.workspacePath };
            const result =
              invocation.name === "sessions.cake"
                ? yield* handle.callCakeOperation(
                    invocation.arguments.command,
                    invocation.arguments.input ?? {},
                  )
                : yield* handle.inspectSession({
                    ...invocation.arguments,
                    kind: yield* Schema.decodeUnknownEffect(
                      Schema.Literals(["context", "usage", "commands"]),
                    )(invocation.name.slice("sessions.".length)),
                  });
            return toJsonValue({ ok: true, command, target, result });
          }
          if (invocation.name === "sessions.info") {
            if (chatSession)
              return toJsonValue({
                ok: true,
                command,
                session: {
                  sessionId,
                  kind: "chat-session",
                  chatId: chatSession.chatId,
                  ...chatSession.origin,
                },
              });
            // One catalog entry for the title. No transcript, runtime or other session is opened.
            const location = yield* metadata.findLocation({ sessionId });
            const familyState = yield* (yield* SessionFamilyStorage).state();
            const family = familyState.families.find((family) =>
              familyMemberIds(family).includes(sessionId),
            );
            const resolved =
              (yield* resolutionNamespace(sessionId, metadata.archiveLocation(location))) ===
              "resolved";
            const spawn = familyState.spawnedSessions.find(
              (spawn) => spawn.sessionId === sessionId,
            );
            const runtimes = yield* CakeSessionRuntimes;
            const [runtime, entry, contextMetadata] = yield* Effect.all([
              runtimes.currentStatus({ ...location, sessionId }),
              runtimes
                .catalogEntry(location, sessionId)
                .pipe(Effect.orElseSucceed(() => undefined)),
              runtimes
                .contextMetadata({ ...location, sessionId })
                .pipe(Effect.orElseSucceed(() => undefined)),
            ]);
            const title = entry?.title ?? spawn?.title;
            const waitsFor = resolved ? undefined : (yield* currentMergeWaits()).get(sessionId);
            const status = runtime?.streaming
              ? "running"
              : runtime?.waitingForBackground
                ? "waiting-for-background"
                : waitsFor
                  ? "waiting-for-session"
                  : "idle";
            const outcome = currentSessionOutcome(
              runtime?.latestTurnOutcome,
              spawn?.lastReport?.status,
              Boolean(
                runtime?.streaming ||
                runtime?.waitingForBackground ||
                runtime?.recoveryIssue ||
                waitsFor,
              ),
            );
            return toJsonValue({
              ok: true,
              command,
              session: {
                sessionId,
                ...(title ? { title } : null),
                purpose: sessionPurpose(familyState, sessionId),
                deepLink: sessionLink(sessionId),
                projectPath: location.projectPath,
                ...(contextMetadata ? { contextMetadata } : null),
                ...(yield* sessionOrigin({ ...location, sessionId })),
                workspacePath: location.workingDirectory,
                resolved,
                lifecycle: resolved ? "resolved" : "active",
                ...(family
                  ? {
                      familyId: family.familyId,
                      familyRootSessionId: family.parentSessionId,
                      familyParentSessionId:
                        familyMember(family, sessionId)?.parentSessionId ?? sessionId,
                    }
                  : null),
                ...(outcome ? { outcome } : null),
              },
              status,
              ...(waitsFor ? { waitsFor } : null),
            });
          }
          const known = yield* lookupSession(sessionId);
          const target = { workspacePath: known.workingDirectory, sessionId };
          if (invocation.name === "sessions.cake")
            return toJsonValue({
              ok: true,
              command,
              target,
              result: yield* projectSessions.callCakeOperation(
                { sessionId },
                invocation.arguments.command,
                invocation.arguments.input ?? {},
              ),
            });
          const kind = invocation.name.slice("sessions.".length);
          // The decoder above owns the query vocabulary, not arbitrary agent strings.
          const query = yield* Schema.decodeUnknownEffect(
            Schema.Literals(["context", "usage", "commands"]),
          )(kind);
          yield* projectSessions.acquireTarget(
            known.location ?? (yield* metadata.findLocation({ sessionId })),
            sessionId,
            false,
          );
          return toJsonValue({
            ok: true,
            command,
            target,
            result: yield* sessionChats.inspect({
              ...invocation.arguments,
              sessionId,
              kind: query,
            }),
          });
        }
      }
    },
    (effect, _command, _input, caller) => {
      // A widget shows its own results.
      if (!caller || caller.kind === "widget") return effect;
      const chat = { ...caller, kind: caller.kind };
      return effect.pipe(Effect.tap((result) => agentActionNotices.present(result, chat)));
    },
    Effect.mapError((cause) =>
      cause instanceof AgentControlError
        ? cause
        : new AgentControlError({
            message: cause instanceof Error ? cause.message : String(cause),
          }),
    ),
  );
