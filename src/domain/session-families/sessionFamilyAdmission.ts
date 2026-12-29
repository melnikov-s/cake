import { createHash } from "node:crypto";
import type { ResultDelivery } from "../../contracts/conversations/result-delivery";
import { childSessionStartup } from "./childSessionStartup";
import {
  ensureBoard,
  boardIdFor,
  append as appendBoardAssignment,
} from "../artifacts/messageBoards";
import { ChildSessionAssignment } from "../../contracts/project-sessions/child-session-assignment";
import { MessageBoardStorage } from "../../services/storage/MessageBoardStorage";
import { RuntimeRecoveryStorage } from "../../services/storage/RuntimeRecoveryStorage";
import { DateTime, Effect, Exit, Schema } from "effect";
import type { ChatConfiguration } from "../../contracts/conversations/session-contract";
import { resolveIntegrationModel } from "../model-preferences/integration-models";
import { cakeModelCatalog } from "../model-presets/cake-model-selection";
import { requireLaunchModel } from "../model-presets/launch-model";
import { isPiSelection } from "../../contracts/model-presets/cake-model-selection";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
} from "../../services/integrations/CakeSessionRuntimes";
import { parseScheduledMessage } from "../../contracts/conversations/scheduled-message-envelope";
import type { ProjectSessionLocation } from "../../contracts/project-sessions/project-session-data";
import {
  resolutionNamespace,
  resolvedFamilyMessage,
} from "../project-sessions/projectSessionResolution";
import {
  SessionArchiveStorage,
  type SessionArchiveLocation,
} from "../../services/storage/SessionArchiveStorage";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import {
  familyChildren,
  familyDepth,
  taskOwner,
  type FamilyTurn,
  type SessionFamilyDocument,
} from "../../contracts/session-families/session-family-document";
import { SessionFamilyStorageError } from "../../contracts/storage/session-family-storage-errors";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import {
  encodeCrossSessionMessage,
  parseCrossSessionMessage,
  type CrossSessionContextSnapshot,
} from "../../contracts/conversations/cross-session-message";

const failure = (message: string) =>
  new SessionFamilyStorageError({ operation: "familyLifecycle", message });

/** Runs inside the same family lock as lifecycle and creation admission. */
export const assertAdmission = Effect.fn("SessionFamilies.assertAdmission")(function* (
  sessionId: string,
  location: SessionArchiveLocation,
) {
  if ((yield* (yield* SessionFamilyStorage).state()).pendingWithdrawals?.includes(sessionId))
    return yield* failure(
      `Session ${sessionId}: Resolve did not finish. Retry Resolve on the session or its family parent before starting work.`,
    );
  // A send can have acquired its runtime before Resolve won the admission lock.
  // A standalone session, like a family, must be restored before accepting that send.
  if ((yield* resolutionNamespace(sessionId, location)) !== "resolved") return;
  const family = yield* (yield* SessionFamilyStorage).familyForMember(sessionId);
  return yield* failure(
    family ? resolvedFamilyMessage : `Restore session ${sessionId} before starting work`,
  );
});

/**
 * A delegated session that waited for another one's work goes on with its task. Whoever gave it that
 * task hears how it ends, as if the session had not stopped in between.
 */
function resumedTask(
  document: SessionFamilyDocument,
  sessionId: string,
  turnId: string,
): FamilyTurn | undefined {
  const owner = taskOwner(document, sessionId);
  if (!owner) return undefined;
  const resultDelivery =
    document.spawnedSessions.find((item) => item.sessionId === sessionId)?.resultDelivery ??
    "notification";
  return resultDelivery === "ignore"
    ? undefined
    : {
        sessionId,
        senderSessionId: owner,
        turnId,
        requestMessageId: sessionId,
        threadId: sessionId,
        reported: false,
        resultDelivery,
        // Cake's message started this turn, and its answer is still for the owner of the task.
        adopted: true,
      };
}

export const admitTurn = Effect.fn("SessionFamilies.admitTurn")(function* <E, R>(
  sessionId: string,
  location: SessionArchiveLocation,
  input: { readonly turnId: string; readonly text: string },
  accept: Effect.Effect<void, E, R>,
) {
  const storage = yield* SessionFamilyStorage;
  yield* storage.withMemberLock(
    sessionId,
    Effect.gen(function* () {
      yield* assertAdmission(sessionId, location);

      const request = parseCrossSessionMessage(input.text);
      const senderSessionId = request?.metadata.sender.sessionId;

      // A reply obligation belongs to this one message, never to the session
      // relationship: user-started turns and messages that asked for no
      // response are not journaled and therefore never produce notices.
      if (
        request &&
        request.metadata.expectsResponse &&
        !request.metadata.generatedNotice &&
        senderSessionId !== undefined
      )
        yield* storage.recordTurn({
          sessionId,
          senderSessionId,
          turnId: input.turnId,
          requestMessageId: request.metadata.messageId,
          threadId: request.metadata.threadId,
          reported: false,
          resultDelivery: request.metadata.resultDelivery ?? "notification",
        });
      const resumed =
        parseScheduledMessage(input.text)?.origin.cause?._tag === "SessionMerged"
          ? resumedTask(yield* storage.state(), sessionId, input.turnId)
          : undefined;
      if (resumed) yield* storage.recordTurn(resumed);
      yield* accept.pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) ? storage.completeNotice(input.turnId) : Effect.void,
        ),
      );
    }),
  );
});

export const createChild = Effect.fn("SessionFamilies.createChild")(
  function* <E, R, E2 = never, R2 = never, E3 = never, R3 = never, E4 = never, R4 = never>(
    parentSessionId: string,
    location: ProjectSessionLocation,
    input: {
      requestId: string;
      title: string;
      assignment: ChildSessionAssignment;
      model: ChatConfiguration;
      resultDelivery?: ResultDelivery;
      worktreeName?: string;
      senderContext: CrossSessionContextSnapshot;
    },
    runtimeOptions: (
      sessionId: string,
      childLocation: ProjectSessionLocation,
      newSession: boolean,
    ) => Effect.Effect<CakeSessionRuntimeAcquireOptions, E, R>,
    createIsolatedLocation?: (
      worktreeName: string,
    ) => Effect.Effect<ProjectSessionLocation, E2, R2>,
    resolveLocation?: (workingDirectory: string) => Effect.Effect<ProjectSessionLocation, E3, R3>,
    discardIsolatedLocation?: (workingDirectory: string) => Effect.Effect<void, E4, R4>,
  ) {
    const storage = yield* SessionFamilyStorage;
    const sessions = yield* CakeSessionRuntimes;
    const archive = yield* SessionArchiveStorage;
    const catalogs = yield* SessionCatalogChanges;
    // Validate even backend-direct callers before creating a reservation or runtime.
    const assignment = yield* Schema.decodeUnknownEffect(ChildSessionAssignment)(input.assignment);
    const configuration = yield* isPiSelection(input.model)
      ? resolveIntegrationModel(input.model)
      : requireLaunchModel(input.model, cakeModelCatalog((yield* ApplicationState).snapshot()));
    const archiveLocation = (workingDirectory: string) => ({
      cwd: workingDirectory,
      activeRoot: location.sessionDirectory,
      resolvedRoot: location.resolvedSessionDirectory,
    });
    const publish = (sessionId: string, workingDirectory: string) =>
      catalogs.publish({
        _tag: "ProjectSessionChanged",
        sessionId,
        projectPath: location.projectPath,
        workingDirectory,
        resolved: false,
      });
    const childLocationFor = Effect.fn("SessionFamilies.childLocationFor")(function* (
      workingDirectory: string,
    ) {
      if (workingDirectory === location.workingDirectory) return location;
      if (resolveLocation) return yield* resolveLocation(workingDirectory);
      return yield* new SessionFamilyStorageError({
        operation: "createChild",
        message: `Child Working Directory unavailable: ${workingDirectory}`,
      });
    });
    const requestId = createHash("sha256")
      .update(JSON.stringify([parentSessionId, input.requestId]))
      .digest("hex");
    const prepared = yield* storage.withMemberLock(
      parentSessionId,
      Effect.gen(function* () {
        yield* assertAdmission(parentSessionId, archiveLocation(location.workingDirectory));
        const existing = yield* storage.familyForMember(parentSessionId);
        const retriedChild = existing?.children.find((item) => item.requestId === requestId);
        let childLocation = retriedChild
          ? yield* childLocationFor(retriedChild.workingDirectory)
          : location;
        if (!retriedChild && input.worktreeName) {
          if (!createIsolatedLocation)
            return yield* new SessionFamilyStorageError({
              operation: "createChild",
              message: "Isolated child worktree creation is unavailable",
            });
          childLocation = yield* createIsolatedLocation(input.worktreeName);
        }
        const childSessionId = crypto.randomUUID();
        const reservation = {
          familyId: existing?.familyId ?? crypto.randomUUID(),
          parentSessionId,
          parentWorkingDirectory: location.workingDirectory,
          childSessionId,
          assignmentTopic: `child-${childSessionId}`,
          childWorkingDirectory: childLocation.workingDirectory,
          resultDelivery: input.resultDelivery ?? "notification",
          requestId,
          projectPath: location.projectPath,
          createdAt: DateTime.formatIso(yield* DateTime.now),
        };
        if (location.managedWorktree)
          Object.assign(reservation, {
            parentManagedWorktreePath: location.managedWorktree.worktreePath,
          });
        if (childLocation.managedWorktree)
          Object.assign(reservation, {
            childManagedWorktreePath: childLocation.managedWorktree.worktreePath,
          });
        const family = yield* storage
          .addChild(reservation)
          .pipe(
            Effect.tapError(() =>
              !retriedChild &&
              childLocation.workingDirectory !== location.workingDirectory &&
              discardIsolatedLocation
                ? discardIsolatedLocation(childLocation.workingDirectory)
                : Effect.void,
            ),
          );
        const reservedChild = family.children.find((item) => item.requestId === requestId);
        if (reservedChild)
          yield* storage.registerPurpose({
            sessionId: reservedChild.sessionId,
            projectPath: location.projectPath,
            purpose: "delegated",
            createdPurpose: "delegated",
          });
        const originatingSession = yield* sessions
          .catalogEntry(
            {
              workingDirectory: family.workingDirectory,
              sessionDirectory: location.sessionDirectory,
            },
            family.parentSessionId,
          )
          .pipe(Effect.catch(() => Effect.succeed(undefined)));
        const child = family.children.find((item) => item.requestId === requestId);
        if (!child)
          return yield* new SessionFamilyStorageError({
            operation: "createChild",
            message: "Child reservation missing",
          });
        yield* publish(parentSessionId, location.workingDirectory);
        const assigned = yield* Effect.result(
          Effect.gen(function* () {
            if (!child.assignmentTopic)
              return yield* failure(
                "This is a bootstrap-first child; create a new assignment-first child instead",
              );
            yield* ensureBoard(family, originatingSession?.title);
            const boardId = boardIdFor(family.familyId);
            const previous = (yield* (yield* MessageBoardStorage).entries(boardId)).find(
              (entry) =>
                entry.topic === child.assignmentTopic && entry.authorSessionId === parentSessionId,
            );
            if (previous) {
              if (
                previous.description !== assignment.description ||
                previous.body !== assignment.body
              )
                return yield* failure(
                  "Retry must use the original assignment; publish later changes on the Workboard",
                );
              return { boardId, sequence: previous.sequence };
            }
            const posted = yield* appendBoardAssignment(parentSessionId, {
              ...assignment,
              audience: [child.sessionId],
              topic: child.assignmentTopic,
            });
            return { boardId, sequence: posted.entry.sequence };
          }),
        );
        if (assigned._tag === "Failure")
          return {
            family,
            child,
            childLocation,
            handle: undefined,
            error: String(assigned.failure),
            stage: "assignment" as const,
          };
        // A runtime or transcript alone is not evidence of initial-turn admission.
        // Any durable journal (including stopped/canceled work) forbids relaunch.
        const record = yield* (yield* RuntimeRecoveryStorage).get(child.sessionId);
        if (record)
          return {
            family,
            child,
            childLocation,
            handle: undefined,
            assignmentReceipt: assigned.success,
            admissionState: record.state,
          };
        const archived = yield* archive.locate(
          child.sessionId,
          archiveLocation(childLocation.workingDirectory),
        );
        const acquired = yield* Effect.result(
          Effect.gen(function* () {
            const options = yield* runtimeOptions(child.sessionId, childLocation, !archived);
            options.runtime.initialConfiguration = configuration;
            const handle = yield* sessions.acquire(options);
            // An SDK owner may have durably accepted before Cake observed the
            // receipt. Never rename, reconfigure or resubmit a withdrawn turn.
            const receipt =
              retriedChild && handle.inputReceipt
                ? yield* handle.inputReceipt(child.sessionId)
                : undefined;
            if (receipt) return { receipt };
            // Immutable integrations receive their model at open; configuration
            // after acquisition is a separate, optional capability.
            if (
              !configuration.integration ||
              configuration.integration === "pi" ||
              (yield* handle.snapshot()).integrationCapabilities?.configure
            )
              yield* handle.applyConfiguration(configuration);
            yield* handle.rename(input.title);
            return { handle };
          }),
        );
        if (acquired._tag === "Failure") {
          yield* publish(parentSessionId, location.workingDirectory);
          return {
            family,
            child,
            childLocation,
            handle: undefined,
            error: String(acquired.failure),
            stage: "runtime" as const,
            assignmentReceipt: assigned.success,
          };
        }
        return {
          family,
          child,
          childLocation,
          handle: acquired.success.handle,
          admissionState:
            acquired.success.receipt === "canceled" ? "stopped" : acquired.success.receipt,
          assignmentReceipt: assigned.success,
        };
      }),
    );
    const identity = {
      familyId: prepared.family.familyId,
      parentSessionId,
      childSessionId: prepared.child.sessionId,
      workingDirectory: prepared.childLocation.workingDirectory,
      familyChildOrder: familyChildren(prepared.family, parentSessionId).findIndex(
        (child) => child.sessionId === prepared.child.sessionId,
      ),
      familyDepth: familyDepth(prepared.family, prepared.child.sessionId) ?? 0,
      resultDelivery: prepared.child.resultDelivery ?? "notification",
      requestId: input.requestId,
      assignment: prepared.assignmentReceipt,
    };
    if (!prepared.handle)
      return {
        ...identity,
        launch: prepared.error
          ? { status: "failed", stage: prepared.stage, message: prepared.error, retryable: true }
          : { status: "already-admitted", state: prepared.admissionState },
      };
    const assignmentTopic = prepared.child.assignmentTopic;
    if (!assignmentTopic)
      return yield* failure("Cannot render child startup without its persisted assignment topic");
    const initialMessage = encodeCrossSessionMessage(
      childSessionStartup({
        resultDelivery: identity.resultDelivery,
        assignmentReceipt: prepared.assignmentReceipt,
        assignment,
      }),
      {
        version: 1,
        messageId: prepared.child.sessionId,
        threadId: prepared.family.familyId,
        sequence: 1,
        expectsResponse: identity.resultDelivery !== "ignore",
        resultDelivery: identity.resultDelivery,
        context: input.senderContext,
        sender: {
          sessionId: parentSessionId,
          title: `Parent session ${parentSessionId}`,
          kind: "project-session",
          projectName: location.projectName,
          workingDirectory: location.workingDirectory,
        },
      },
    );
    const handle = prepared.handle;
    // Family children support their parent's outcome; only independent session
    // admission creates automatic to-dos. Retries must not backfill child tasks either.
    const launched = yield* Effect.result(
      handle.submit({
        turnId: prepared.child.sessionId,
        delivery: "prompt",
        text: initialMessage,
        attachments: [],
        markdown: false,
      }),
    );
    if (launched._tag === "Failure") {
      return {
        ...identity,
        launch: {
          status: "failed",
          stage: "admission",
          message: String(launched.failure),
          retryable: true,
        },
      };
    }
    yield* publish(prepared.child.sessionId, prepared.childLocation.workingDirectory);
    return { ...identity, launch: { status: "accepted", turnId: launched.success } };
  },
  (effect, parentSessionId, _location, input) =>
    Effect.gen(function* () {
      const storage = yield* SessionFamilyStorage;
      return yield* storage.withCreationLock(
        JSON.stringify([parentSessionId, input.requestId]),
        effect,
      );
    }),
);
