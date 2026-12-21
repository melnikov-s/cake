import { isRetiredModel, retiredModelMessage } from "../../contracts/model-presets/retired-model";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { Effect, Stream } from "effect";
import { SavedDraftStorage } from "../../services/storage/SavedDraftStorage";
import { SavedDraftError } from "../../contracts/storage/saved-draft-storage-errors";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import { isPiSelection } from "../../contracts/model-presets/cake-model-selection";
import { cakeModelCatalog } from "../model-presets/cake-model-selection";
import { integrationDefault, requireLaunchModel } from "../model-presets/launch-model";
import * as projectSessionLocations from "./projectSessionLocations";
import * as projectSessionOperations from "./projectSessionOperations";
import * as managedWorktrees from "../worktrees/managedWorktrees";
import type { SavedDraft } from "../../contracts/project-sessions/saved-draft-data";

const requireProject = Effect.fn("SavedDrafts.requireProject")(function* (projectPath: string) {
  const locations = yield* projectSessionLocations.locations();
  if (
    !locations.some(
      (item) => item.projectPath === projectPath && item.workingDirectory === projectPath,
    )
  )
    return yield* new SavedDraftError({
      operation: "project",
      message: "Project is not registered",
    });
});

// The claim is visible before worktree creation and Pi admission. During that
// window another client must not release it just because Pi has no input yet.
const liveActivations = new WeakMap<SavedDraftStorage["Service"], Set<string>>();

const activationEvidence = Effect.fn("SavedDrafts.activationEvidence")(function* (
  record: SavedDraft,
) {
  const sessions = yield* CakeSessionRuntimes;
  const configuration = yield* ProjectSessionConfiguration;
  const target = {
    workingDirectory: record.workingDirectory,
    sessionDirectory: configuration.sessionDirectory,
    sessionId: record.sessionId,
  };
  const status = yield* sessions.currentStatus(target);
  const cold = yield* sessions.firstTurnEvidence(target, record);
  if (cold === "accepted") return cold;
  // Activity or a recovery intent blocks retry, but is not itself proof that
  // the input made it through preparation into the transcript.
  if (status?.pending || status?.streaming) return "active" as const;
  return status?.recoveryIssue ? ("uncertain" as const) : cold;
});

// A lost start receipt can leave an accepted first turn without its task. Use the
// same idempotent bookkeeping as live admission, never replay the saved input.
const completeAccepted = Effect.fn("SavedDrafts.completeAccepted")(function* (record: SavedDraft) {
  if (record.text.trim() || record.attachments.length)
    yield* projectSessionOperations.ensureStartedSessionTodo(record.projectPath, {
      sessionId: record.sessionId,
      name: record.title,
      text: record.text,
      attachments: record.attachments,
    });
  return yield* (yield* SavedDraftStorage).complete(record.sessionId, record.revision);
});

export const reconcileInterrupted = Effect.fn("SavedDrafts.reconcileInterrupted")(function* () {
  const storage = yield* SavedDraftStorage;
  for (const record of yield* storage.list()) {
    if (record.status !== "activating" || liveActivations.get(storage)?.has(record.sessionId))
      continue;
    const evidence = yield* activationEvidence(record).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not check saved Draft activation", record.sessionId, cause),
      ),
    );
    if (evidence !== "accepted") continue;
    yield* completeAccepted(record).pipe(
      Effect.catch((cause) =>
        Effect.gen(function* () {
          // Another refresh/recovery may have settled the same claim. Do not
          // overwrite a newer revision or make its list request fail.
          const latest = (yield* storage.list()).find(
            (item) => item.sessionId === record.sessionId,
          );
          if (latest?.revision === record.revision) return yield* cause;
        }),
      ),
    );
  }
});

export const list = Effect.fn("SavedDrafts.list")(function* () {
  // A lost completion receipt can settle after startup. Recheck authoritative
  // Pi evidence whenever clients refresh; uncertain absences remain claimed.
  yield* reconcileInterrupted();
  return yield* (yield* SavedDraftStorage).list();
});

export const observe = Stream.unwrap(
  Effect.gen(function* () {
    yield* reconcileInterrupted();
    return (yield* SavedDraftStorage).observe();
  }),
);

/** A user can release the claim only after an explicit check and no live or
 * persisted input evidence. Absence never authorizes automatic replay. */
export const recoverUncertain = Effect.fn("SavedDrafts.recoverUncertain")(function* (
  sessionId: string,
  expectedRevision: number,
) {
  const storage = yield* SavedDraftStorage;
  const record = (yield* storage.list()).find((item) => item.sessionId === sessionId);
  if (!record || record.status !== "activating")
    return yield* new SavedDraftError({ operation: "recover", message: "No uncertain activation" });
  if (record.revision !== expectedRevision)
    return yield* new SavedDraftError({
      operation: "recover",
      message: `Revision conflict: current revision ${record.revision}`,
    });
  if (liveActivations.get(storage)?.has(sessionId))
    return yield* new SavedDraftError({
      operation: "recover",
      message: "Draft activation is still running",
    });
  const evidence = yield* activationEvidence(record).pipe(
    Effect.mapError(
      (cause) => new SavedDraftError({ operation: "recover", message: cause.message }),
    ),
  );
  if (evidence === "accepted") return yield* completeAccepted(record);
  if (evidence !== "unsubmitted")
    return yield* new SavedDraftError({
      operation: "recover",
      message:
        evidence === "active"
          ? "Pi has an active or pending turn"
          : "Pi's first turn could not be verified; the saved Draft was kept",
    });
  return yield* storage.release(sessionId, expectedRevision);
});

export const create = Effect.fn("SavedDrafts.create")(function* (input: {
  readonly projectPath: string;
  readonly title: string;
  readonly text: string;
  readonly attachments: SavedDraft["attachments"];
  readonly configuration?: SavedDraft["configuration"];
  readonly sessionId?: string;
  readonly createdAt?: string;
  readonly modifiedAt?: string;
  readonly labelIds?: ReadonlyArray<string>;
  readonly resolved?: boolean;
}) {
  yield* requireProject(input.projectPath);
  const now = new Date().toISOString();
  const record: SavedDraft = {
    sessionId: input.sessionId ?? crypto.randomUUID(),
    projectPath: input.projectPath,
    workingDirectory: input.projectPath,
    title: input.title,
    text: input.text,
    attachments: [...input.attachments],
    ...(input.configuration ? { configuration: input.configuration } : null),
    labelIds: [...(input.labelIds ?? [])],
    resolved: input.resolved ?? false,
    createdAt: input.createdAt ?? now,
    modifiedAt: input.modifiedAt ?? now,
    revision: 1,
    status: "saved",
  };
  return yield* (yield* SavedDraftStorage).create(record);
});

export const update = Effect.fn("SavedDrafts.update")(function* (
  record: SavedDraft,
  expectedRevision: number,
) {
  yield* requireProject(record.projectPath);
  return yield* (yield* SavedDraftStorage).update(
    { ...record, modifiedAt: new Date().toISOString() },
    expectedRevision,
  );
});

export const remove = Effect.fn("SavedDrafts.remove")(function* (
  sessionId: string,
  expectedRevision: number,
) {
  yield* (yield* SavedDraftStorage).remove(sessionId, expectedRevision);
});

/** The durable claim precedes native work. Unknown acceptance remains claimed, never blindly replayed. */
export const activate = Effect.fn("SavedDrafts.activate")(function* (input: {
  readonly sessionId: string;
  readonly expectedRevision: number;
  readonly workingDirectory?: string;
  readonly worktreeName?: string;
}) {
  const storage = yield* SavedDraftStorage;
  const existing = (yield* storage.list()).find((record) => record.sessionId === input.sessionId);
  if (!existing)
    return yield* new SavedDraftError({ operation: "activate", message: "Saved Draft not found" });
  yield* requireProject(existing.projectPath);
  if (existing.status === "saved" && !existing.text.trim() && !existing.attachments.length)
    return yield* new SavedDraftError({
      operation: "activate",
      message: "Add a message or attachment before starting a saved Draft",
    });
  if (input.workingDirectory && input.worktreeName)
    return yield* new SavedDraftError({
      operation: "activate",
      message: "Choose a Working Directory or a new Managed Worktree, not both",
    });
  if (input.workingDirectory && !input.worktreeName) {
    const locations = yield* projectSessionLocations.locations();
    if (
      !locations.some(
        (location) =>
          location.projectPath === existing.projectPath &&
          location.workingDirectory === input.workingDirectory,
      )
    )
      return yield* new SavedDraftError({
        operation: "activate",
        message: "Working Directory does not belong to this Project",
      });
  }
  const state = (yield* ApplicationState).snapshot();
  const models = cakeModelCatalog(state);
  const configuration =
    existing.configuration ??
    integrationDefault(models) ??
    state.modelPresets.find((preset) => preset.id === state.defaultModelPresetId);
  if (isRetiredModel(configuration))
    return yield* new SavedDraftError({ operation: "activate", message: retiredModelMessage });
  // A missing owner or model is a deterministic pre-admission failure. Leave the draft
  // editable and avoid reserving a worktree so the user can fix it and retry.
  if (configuration && !isPiSelection(configuration))
    yield* requireLaunchModel(configuration, models).pipe(
      Effect.mapError(
        (cause) => new SavedDraftError({ operation: "activate", message: cause.message }),
      ),
    );
  let live = liveActivations.get(storage);
  if (!live) liveActivations.set(storage, (live = new Set()));
  const activations = live;
  return yield* Effect.acquireUseRelease(
    Effect.sync(() => {
      if (activations.has(input.sessionId)) return false;
      activations.add(input.sessionId);
      return true;
    }),
    (acquired) =>
      Effect.gen(function* () {
        if (!acquired)
          return yield* new SavedDraftError({
            operation: "activate",
            message: "Draft activation is still running",
          });
        const claimed = yield* storage.claim(
          input.sessionId,
          input.expectedRevision,
          input.workingDirectory ?? existing.projectPath,
        );
        const worktree = input.worktreeName
          ? yield* managedWorktrees
              .create({
                projectPath: claimed.projectPath,
                worktreeName: input.worktreeName,
                backgroundSetup: true,
              })
              .pipe(Effect.tapError(() => storage.release(claimed.sessionId, claimed.revision)))
          : undefined;
        const actual = worktree
          ? yield* storage.assignWorkingDirectory(
              claimed.sessionId,
              claimed.revision,
              worktree.worktreePath,
            )
          : claimed;
        const workingDirectory = actual.workingDirectory;
        yield* projectSessionOperations.start({
          sessionId: claimed.sessionId,
          projectPath: claimed.projectPath,
          workingDirectory,
          text: claimed.text,
          attachments: claimed.attachments,
          renderUserMessageAsMarkdown: true,
          name: claimed.title,
          ...(configuration ? { configuration } : null),
          ...(claimed.labelIds.length ? { labelIds: claimed.labelIds } : null),
        });
        const completed = yield* storage.complete(actual.sessionId, actual.revision);
        return {
          record: completed,
          workingDirectory,
          ...(worktree ? { managedWorktree: worktree } : null),
        };
      }),
    (acquired) =>
      Effect.sync(() => {
        if (acquired) activations.delete(input.sessionId);
      }),
  );
});
