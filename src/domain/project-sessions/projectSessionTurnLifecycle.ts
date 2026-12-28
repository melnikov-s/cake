import { Effect, Option, Schedule } from "effect";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { ActivityHistory } from "../../services/storage/ActivityHistory";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { parseScheduledMessage } from "../../contracts/conversations/scheduled-message-envelope";
import { substantiveTurnResult } from "../../contracts/pi/turn-result-data";
import {
  lostWorkReport,
  projectSessionTurnReport,
  stoppedTurnReport,
} from "./projectSessionTurnReport";
import type { ProjectSessionLocation } from "../../contracts/project-sessions/project-session-data";
import type { CakeSessionRuntimeAcquireOptions } from "../../services/integrations/CakeSessionRuntimes";
import { AutomationEvents } from "../../services/automations/AutomationEvents";
import { SessionCoordination } from "../../services/session-catalogs/SessionCoordination";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import { ProjectTodoReports } from "../../services/projects/ProjectTodoReports";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionArchiveStorage } from "../../services/storage/SessionArchiveStorage";
import { focusSessionIds } from "../../contracts/session-families/session-family-document";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { setSessionUnread } from "../application/application";
import { publishProjectSession as publishProjectAutomationEvent } from "../automations/automationSourceEvents";
import * as sessionFamilyAdmission from "../session-families/sessionFamilyAdmission";
import { familyMember } from "../../contracts/session-families/session-family-document";
import { sessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import { sessionCapture } from "./sessionMemory";
import { resolutionNamespace } from "./projectSessionResolution";

type TurnLifecycle = Required<
  Pick<
    CakeSessionRuntimeAcquireOptions,
    | "onTurnActivityChanged"
    | "onSessionCreated"
    | "admitTurn"
    | "onTurnSettled"
    | "waitsForBackground"
    | "onBackgroundLost"
    | "checkExecution"
  >
>;

/** Captures authorities, not snapshots: admission and settlement read current family state. */
export const makeTurnLifecycle = Effect.fn("ProjectSessions.makeTurnLifecycle")(function* ({
  sessionId,
  location,
  handoffRoot,
  sideChatSessionId,
}: {
  readonly handoffRoot?: string | undefined;
  readonly sideChatSessionId?: string | undefined;
  readonly sessionId: string;
  readonly location: ProjectSessionLocation;
}) {
  const application = yield* ApplicationState;
  const archive = yield* SessionArchiveStorage;
  const families = yield* SessionFamilyStorage;
  const coordination = yield* SessionCoordination;
  const catalogs = yield* SessionCatalogChanges;
  const configuration = yield* ProjectSessionConfiguration;
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const writable = Option.isSome(bindings)
    ? bindings.value.withAdmission(sessionId, "write", Effect.void)
    : Effect.void;
  const history = yield* Effect.serviceOption(ActivityHistory);
  const automationEvents = yield* Effect.serviceOption(AutomationEvents);
  const todoReports = yield* Effect.serviceOption(ProjectTodoReports);
  const identity = {
    sessionId,
    projectPath: location.projectPath,
    workingDirectory: location.workingDirectory,
    sessionDirectory: location.sessionDirectory,
  };
  // A finished turn is durably unread until a window shows it, even with no observer.
  const markFinishedTurnUnread = Effect.gen(function* () {
    const namespace = yield* resolutionNamespace(sessionId, {
      cwd: location.workingDirectory,
      activeRoot: location.sessionDirectory,
      resolvedRoot: location.resolvedSessionDirectory,
    });
    if (namespace === "resolved") return;
    yield* setSessionUnread(sessionId, true);
  }).pipe(
    Effect.provideService(ApplicationState, application),
    Effect.provideService(SessionFamilyStorage, families),
    Effect.provideService(SessionArchiveStorage, archive),
    // Unread metadata is best-effort; defects and cancellation are not persistence failures.
    Effect.catch((error) => Effect.logWarning("Could not mark finished turn unread", error)),
  );
  /** The turn that left the work running already told its requester that the work is lost. */
  let toldOfLoss = false;
  const hooks: TurnLifecycle = {
    checkExecution: families.withMemberLock(
      sessionId,
      writable.pipe(
        Effect.andThen(
          sessionFamilyAdmission
            .assertAdmission(sessionId, {
              cwd: location.workingDirectory,
              activeRoot: configuration.sessionDirectory,
              resolvedRoot: configuration.resolvedSessionDirectory,
            })
            .pipe(
              Effect.provideService(SessionFamilyStorage, families),
              Effect.provideService(SessionArchiveStorage, archive),
            ),
        ),
      ),
    ),
    onTurnActivityChanged: catalogs.publish({ _tag: "ProjectSessionActivityChanged", ...identity }),
    onSessionCreated: Effect.sync(() => {
      if (Option.isSome(history))
        history.value.record({
          id: `created:${sessionId}`,
          kind: "session-created",
          title: "Project Session created",
          sessionId,
          projectPath: location.projectPath,
        });
    }).pipe(
      Effect.andThen(
        Option.isSome(automationEvents)
          ? publishProjectAutomationEvent({
              event: "session-created",
              eventId: `created:${sessionId}`,
              sessionId,
              projectPath: location.projectPath,
            }).pipe(
              Effect.provideService(AutomationEvents, automationEvents.value),
              Effect.provideService(SessionFamilyStorage, families),
              Effect.tapError((error) =>
                Effect.logWarning("Automation source event failed", error),
              ),
              Effect.ignore,
            )
          : Effect.void,
      ),
    ),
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
        userText !== undefined &&
        !message &&
        !parseScheduledMessage(input.text)
          ? publishProjectAutomationEvent({
              event: "user-message-received",
              eventId: input.turnId,
              sessionId,
              projectPath: location.projectPath,
              text: userText,
            }).pipe(
              Effect.provideService(AutomationEvents, automationEvents.value),
              Effect.provideService(SessionFamilyStorage, families),
              Effect.tapError((error) =>
                Effect.logWarning("Automation source event failed", error),
              ),
              Effect.ignore,
            )
          : Effect.void;
      // Bind before Pi can settle a fast turn; the existing family policy still owns admission.
      const admit = message
        ? coordination
            .bindTurn(sessionId, message.metadata.messageId, input.turnId)
            .pipe(Effect.andThen(accept))
        : accept;
      return coordination.checkStorage().pipe(
        Effect.andThen(
          sessionFamilyAdmission
            .admitTurn(
              sessionId,
              {
                cwd: location.workingDirectory,
                activeRoot: configuration.sessionDirectory,
                resolvedRoot: configuration.resolvedSessionDirectory,
              },
              input,
              families
                .invalidateAutoMerge(location.workingDirectory, undefined, undefined, sessionId)
                .pipe(Effect.andThen(admit), Effect.andThen(sourceEvent), (effect) =>
                  Effect.andThen(writable, effect),
                ),
            )
            .pipe(
              Effect.provideService(SessionFamilyStorage, families),
              Effect.provideService(SessionArchiveStorage, archive),
            ),
        ),
      );
    },
    // Whoever delegated a task is told once, when it is over. A person reads along.
    waitsForBackground: families
      .state()
      .pipe(Effect.map((state) => sessionPurpose(state, sessionId) === "delegated")),
    onBackgroundLost: (text) =>
      Effect.gen(function* () {
        yield* markFinishedTurnUnread;
        if (toldOfLoss) {
          toldOfLoss = false;
          return;
        }
        const state = yield* families.state();
        if (sessionPurpose(state, sessionId) !== "delegated") return;
        const family = state.families.find((item) => familyMember(item, sessionId));
        const owner =
          state.sessionPurposes?.find((item) => item.sessionId === sessionId)
            ?.delegatedBySessionId ??
          (family && familyMember(family, sessionId)?.parentSessionId) ??
          state.spawnedSessions.find((item) => item.sessionId === sessionId)?.requester.sessionId;
        if (!owner) return;
        // No request waits for an answer any more, so this is a report of its own. It wakes the
        // owner, because nothing else would.
        yield* families.recordTurn({
          sessionId,
          senderSessionId: owner,
          turnId: crypto.randomUUID(),
          requestMessageId: sessionId,
          threadId: sessionId,
          reported: false,
          resultDelivery: "reply",
          outcome: "failed",
          report: { outcome: "failed", text },
        });
      }),
    onTurnSettled: (event) =>
      Effect.gen(function* () {
        // A withdrawn input was not delivered. Record its actual outcome without
        // reactivating the report, board, automation, or to-do delivery paths.
        if (event.withdrawnByResolve) {
          yield* coordination.settleTurn(event.turnId, event.outcome);
          return;
        }
        const familyState = yield* families.state();
        if (
          !familyState.retainedResolution?.turns.some((turn) => turn.turnId === event.turnId) &&
          Option.isSome(automationEvents) &&
          event.outcome === "complete" &&
          event.result?.stopReason === "stop" &&
          event.result.entryId
        )
          yield* publishProjectAutomationEvent({
            event: "assistant-response-completed",
            eventId: `${sessionId}:${event.result.entryId}`,
            sessionId,
            projectPath: location.projectPath,
            sourceMessageId: event.result.entryId,
            text: event.result.text,
          }).pipe(
            Effect.provideService(AutomationEvents, automationEvents.value),
            Effect.provideService(SessionFamilyStorage, families),
            Effect.tapError((error) => Effect.logWarning("Automation source event failed", error)),
            Effect.ignore,
          );
        const boardDeliveries = familyState.boardDeliveries ?? [];
        if (boardDeliveries.some((item) => item.turnId === event.turnId))
          yield* families.updateBoardDelivery(
            event.turnId,
            event.outcome === "complete"
              ? "consumed"
              : event.outcome === "aborted"
                ? "canceled"
                : "failed",
            event.message,
          );
        if (
          (event.outcome === "aborted" || event.outcome === "failed") &&
          boardDeliveries.some((item) => item.recipientSessionId === sessionId)
        )
          yield* families.setBoardDeliveryPaused(sessionId, true);
        // An independent receipt write must not discard the Pi answer's family evidence.
        const receipt = yield* coordination
          .settleTurn(event.turnId, event.outcome)
          .pipe(Effect.result);
        const focus = focusSessionIds(familyState).has(sessionId);
        if (!focus && event.outcome !== "aborted") yield* markFinishedTurnUnread;
        // The runtime owns settlement, not each observing window. Publish once,
        // including headless/failed/aborted turns, after the recovery journal and unread flag.
        yield* catalogs.publish({
          _tag: "ProjectSessionTurnSettled",
          ...identity,
        });
        const settlementState = yield* families.state();
        const parked = settlementState.retainedResolution?.turns.find(
          (turn) => turn.turnId === event.turnId,
        );
        const familyTurn =
          parked ?? settlementState.turns.find((turn) => turn.turnId === event.turnId);
        // Retained answers are evidence, not another request to summarize or deliver.
        const todoReport =
          parked || familyTurn?.report ? undefined : substantiveTurnResult(event.result);
        if (!focus && event.outcome !== "aborted" && todoReport && Option.isSome(todoReports))
          yield* todoReports.value.offer({
            projectPath: location.projectPath,
            sessionId,
            ...(event.result?.entryId ? { entryId: event.result.entryId } : null),
            text: todoReport,
          });
        const lost = event.workLost === true && familyTurn !== undefined && !familyTurn.reported;
        toldOfLoss = lost || (toldOfLoss && event.workLost === true);
        const failed = event.outcome === "failed" || event.result?.stopReason === "error" || lost;
        const outcome = event.outcome === "aborted" ? "aborted" : failed ? "failed" : "complete";
        const turnReport = event.handedOver
          ? stoppedTurnReport(familyTurn, event)
          : projectSessionTurnReport(sessionId, familyTurn, outcome, event.result, event.message);
        yield* families
          .settleTurn(
            event.turnId,
            outcome,
            lost && outcome === "failed" ? lostWorkReport(turnReport) : turnReport,
            event.stop,
            {
              sessionId,
              workspacePath: location.workingDirectory,
              mergeReady: !event.workLost && Boolean(substantiveTurnResult(event.result)),
              ...(event.followed ? { followed: true } : null),
              ...(lost ? { workLost: true } : null),
            },
            event.result?.answeredTurnIds,
          )
          .pipe(
            Effect.tapError((error) =>
              Effect.logError("Retrying durable session settlement", error),
            ),
            Effect.retry(Schedule.spaced("1 second")),
          );
        if (receipt._tag === "Failure") return yield* receipt.failure;
      }),
  };
  const dialogue = sideChatSessionId
    ? undefined
    : yield* sessionCapture(sessionId, projectChatSessionId(location.projectPath), handoffRoot);
  return { ...hooks, ...(dialogue ? { dialogue } : null) };
});
