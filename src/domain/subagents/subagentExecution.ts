import { shortId } from "../../contracts/project-sessions/session-reference";
import { personalInstructions } from "../../contracts/application/personal-instructions";
import { restartRecoveryNoticeId } from "../../contracts/conversations/conversation-notice";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import {
  Cause,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Option,
  Queue,
  RcMap,
  Ref,
  Schema,
  Semaphore,
  Scope,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect";
import { attachExisting, detachAdmission } from "../projects/projectTodos";
import { subagentLink } from "../../contracts/subagents/subagent-reference";
import {
  SubagentError,
  SubagentHandleId,
  type SubagentResult,
  type SubagentStartReceipt,
  type SubagentTask,
} from "../../contracts/subagents/subagent-data";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
} from "../../services/integrations/CakeSessionRuntimes";
import {
  operationsSystemPrompt,
  readOnlySubagentSystemPrompt,
  subagentSystemPrompt,
} from "../../services/agent/subagent-system-prompt";
import {
  SubagentCoordinator,
  workerResolutionFenced,
  removeHandle,
  updateHandle,
  type SubagentHandleState,
} from "../../services/subagents/SubagentCoordinator";
import { SubagentEnvironment } from "../../services/subagents/SubagentEnvironment";
import type { SubagentRecord } from "../../services/storage/SubagentStorage";
import { subagentTaskTitle } from "../../contracts/subagents/subagent-presentation";
import type { ParentMessage } from "../../contracts/conversations/agent-update";
import type { RuntimeRecoveryInput } from "../../services/storage/RuntimeRecoveryStorage";
import { asSubagentError as asError } from "./subagent-error-message";
import {
  type PreparedTask,
  delegatedMessage,
  forwardInputs,
  forwardMessages,
  withInputReferences,
  withMessageReferences,
  workerCakeTools,
} from "./subagentTaskPreparation";
import { checkpoint, claimHandle, mutateHandle, requireHandleById } from "./subagentHandleState";
import {
  jsonValue,
  projectParts,
  projectedPartId,
  snapshotResult,
  completeHandle,
  deliverCompletion,
  failHandle,
} from "./subagentCompletion";
import { workerCapture } from "../project-sessions/sessionMemory";
import { expireWhenIdle } from "./subagentLifetime";
const HANDLE_LIFETIME = "30 minutes";
export const noConversation =
  "This subagent has no saved conversation to continue, for example because it was canceled before its first turn. Start a new subagent with the full task.";
const blockedSubagent =
  "This subagent is blocked until it gets an answer. Answer it through its handle if you can. If only the user can decide, set needsAttention on its to-do with the exact question: this turn is minimized in the chat.";
const systemPrompt = (task: SubagentTask, cakeTools: boolean) =>
  subagentSystemPrompt(task.instructions, { cakeTools });

export const observeTurn = Effect.fn("Subagents.observeTurn")(function* (
  handleId: SubagentHandleId,
  delivery: "prompt" | "steer" | "follow-up",
  recovering = false,
) {
  const handle = yield* requireHandleById(handleId);
  const runtimeHandle = handle.runtimeHandle;
  if (!runtimeHandle)
    return yield* new SubagentError({
      operation: delivery,
      message: "The subagent is still starting",
    });
  const ready = yield* Deferred.make<void, SubagentError>();
  const settled = yield* Ref.make<ReadonlyMap<string, { outcome: string; message?: string }>>(
    new Map(),
  );
  const target = yield* Ref.make<Option.Option<string>>(Option.none());
  const targetSettled = yield* Deferred.make<
    { outcome: string; message?: string },
    SubagentError
  >();
  const consume = runtimeHandle.updates.pipe(
    Stream.runForEach((update) =>
      Effect.gen(function* () {
        if (update._tag === "Snapshot") {
          yield* mutateHandle(handleId, (current) => ({
            ...current,
            privateSessionId: update.snapshot.sessionId,
            streaming: update.snapshot.streaming,
            parts: projectParts(update.snapshot.parts),
            usage:
              update.snapshot.usage === undefined
                ? current.usage
                : jsonValue(update.snapshot.usage),
          }));
          yield* Deferred.succeed(ready, undefined);
          return;
        }
        const event = update.event;
        if (event.type === "snapshot-updated") {
          const issue = event.snapshot.parts.find(
            (part) =>
              part.id === restartRecoveryNoticeId &&
              part.kind === "notice" &&
              part.tone === "error",
          );
          if (issue?.kind === "notice") {
            yield* Deferred.fail(
              targetSettled,
              new SubagentError({ operation: "recover", message: issue.detail ?? issue.title }),
            );
            return;
          }
        }
        if (event.type === "snapshot-updated")
          yield* mutateHandle(handleId, (current) => ({
            ...current,
            streaming: event.snapshot.streaming,
            parts: projectParts(event.snapshot.parts),
            usage:
              event.snapshot.usage === undefined ? current.usage : jsonValue(event.snapshot.usage),
          }));
        else if (event.type === "part-updated")
          yield* mutateHandle(handleId, (current) => {
            const partIdentity = Schema.Struct({ id: Schema.String });
            const byId = new Map(
              current.parts.flatMap((part) => {
                const decoded = Schema.decodeUnknownOption(partIdentity)(part);
                return Option.isSome(decoded) ? [[decoded.value.id, part] as const] : [];
              }),
            );
            byId.set(event.part.id, jsonValue(event.part));
            return { ...current, parts: [...byId.values()].slice(-10_000) };
          });
        else if (event.type === "part-removed")
          yield* mutateHandle(handleId, (current) =>
            current.status === "aborted"
              ? current
              : {
                  ...current,
                  parts: current.parts.filter((part) => projectedPartId(part) !== event.partId),
                },
          );
        else if (event.type === "streaming")
          yield* mutateHandle(handleId, (current) => ({
            ...current,
            streaming: event.streaming,
          }));
        else if (event.type === "usage-updated")
          yield* mutateHandle(handleId, (current) => ({
            ...current,
            usage: jsonValue(event.usage),
          }));
        else if (event.type === "turn-settled") {
          const settlement: { outcome: string; message?: string } =
            event.message === undefined
              ? { outcome: event.outcome }
              : { outcome: event.outcome, message: event.message };
          yield* Ref.update(settled, (values) => new Map(values).set(event.turnId, settlement));
          yield* mutateHandle(handleId, (current) => ({
            ...current,
            recovery: {
              ...current.recovery,
              pendingInputs: current.recovery.pendingInputs.filter(
                (input) => input.turnId !== event.turnId,
              ),
            },
          }));
          const currentTarget = yield* Ref.get(target);
          const current = yield* requireHandleById(handleId);
          const settlements = yield* Ref.get(settled);
          if (
            Option.isSome(currentTarget) &&
            current.recovery.pendingInputs.every((input) => settlements.has(input.turnId))
          )
            yield* Deferred.succeed(targetSettled, settlement);
        }
      }),
    ),
  );
  // Turns have no time limit. They end only when the integration settles them, when the worker is
  // aborted or closed, or when its runtime stops publishing updates (e.g. backend exit).
  const stopped = new SubagentError({
    operation: delivery,
    message: "The subagent runtime stopped before its turn settled",
  });
  const observer = yield* consume.pipe(
    Effect.exit,
    Effect.andThen(Deferred.fail(ready, stopped)),
    Effect.andThen(Deferred.fail(targetSettled, stopped)),
    Effect.forkChild,
  );
  yield* Deferred.await(ready);
  yield* checkpoint(handleId);
  // Handoff includes inputs accepted while waiting for a slot or assembling the runtime.
  const coordinator = yield* SubagentCoordinator;
  yield* handle.inputAdmission.withPermit(
    Effect.gen(function* () {
      // Claim the runnable worker in the same state transition as the parent's
      // Resolve fence. A queued worker may be retired without ever starting.
      const inputs = yield* SubscriptionRef.changes(coordinator.state).pipe(
        Stream.filter((state) => !workerResolutionFenced(state, handle.parentSessionId)),
        Stream.mapEffect(() =>
          SubscriptionRef.modify(coordinator.state, (state) =>
            workerResolutionFenced(state, handle.parentSessionId)
              ? ([undefined, state] as const)
              : ([
                  state.handles.get(handleId)?.recovery.pendingInputs ?? [],
                  updateHandle(state, handleId, (current) => ({
                    ...current,
                    status: "running",
                    dispatching: true,
                    recovery: Struct.omit(current.recovery, ["unstartedTask"]),
                    activityRevision: current.activityRevision + 1,
                  })),
                ] as const),
          ),
        ),
        Stream.filter((inputs): inputs is readonly RuntimeRecoveryInput[] => inputs !== undefined),
        Stream.runHead,
        Effect.map(Option.getOrElse(() => [])),
      );
      const firstInput = inputs[0];
      const turnId = inputs.at(-1)?.turnId;
      if (!firstInput || !turnId)
        return yield* new SubagentError({
          operation: "recover",
          message: "Worker has no accepted input to recover",
        });
      if (recovering) yield* runtimeHandle.recover(inputs).pipe(asError(delivery));
      else for (const input of inputs) yield* runtimeHandle.submit(input).pipe(asError(delivery));
      yield* Ref.set(target, Option.some(turnId));
    }).pipe(
      Effect.ensuring(mutateHandle(handleId, (current) => ({ ...current, dispatching: false }))),
    ),
  );
  // Queue removal also changes the accepted set: do not wait forever for a
  // canceled follow-up after the preceding turn has already settled.
  const drained = SubscriptionRef.changes(coordinator.state).pipe(
    Stream.filter((state) => state.handles.get(handleId)?.recovery.pendingInputs.length === 0),
    Stream.runHead,
    Effect.flatMap(() => Ref.get(settled)),
    Effect.flatMap((values) => {
      const last = [...values.values()].at(-1);
      return last ? Effect.succeed(last) : Deferred.await(targetSettled);
    }),
  );
  const settlement = yield* Effect.raceFirst(drained, Deferred.await(targetSettled));
  yield* Fiber.interrupt(observer);
  const finalSnapshot = yield* runtimeHandle.snapshot().pipe(asError(delivery));
  const current = yield* requireHandleById(handleId);
  const status =
    settlement.outcome === "complete"
      ? "complete"
      : settlement.outcome === "aborted"
        ? "aborted"
        : "error";
  return yield* snapshotResult(current, finalSnapshot, status, settlement.message);
});

/** Opens the worker's own session, unless it is open, and runs what the worker has accepted. */
export const executeFirstTurn = Effect.fn("Subagents.executeFirstTurn")(function* (
  handleId: SubagentHandleId,
  recovering = false,
) {
  const current = yield* requireHandleById(handleId);
  const sessions = yield* CakeSessionRuntimes;
  const runtimeHandle =
    current.runtimeHandle ??
    (yield* sessions
      .acquire(current.runtimeOptions)
      .pipe(Effect.provideService(Scope.Scope, current.scope), asError("start")));
  yield* mutateHandle(handleId, (value) => ({ ...value, runtimeHandle }));
  const initial = yield* runtimeHandle.snapshot().pipe(asError("start"));
  yield* mutateHandle(handleId, (value) => ({
    ...value,
    privateSessionId: initial.sessionId,
    streaming: initial.streaming,
    parts: projectParts(initial.parts),
  }));
  const configuration = current.runtimeOptions.runtime.initialConfiguration;
  // Initial selection is supplied at open even for fixed-model owners.
  if (
    configuration &&
    (!initial.integration || initial.integrationCapabilities?.configure) &&
    (configuration.preset ||
      configuration.fastMode ||
      configuration.options ||
      initial.model?.provider !== configuration.provider ||
      initial.model.id !== configuration.modelId ||
      initial.thinkingLevel !== configuration.thinkingLevel)
  )
    yield* runtimeHandle.applyConfiguration(configuration).pipe(asError("start"));
  return yield* observeTurn(handleId, "prompt", recovering);
});

const executeInitial = Effect.fn("Subagents.executeInitial")(function* (
  handleId: SubagentHandleId,
  prepared: PreparedTask,
  restored?: SubagentRecord,
) {
  const coordinator = yield* SubagentCoordinator;
  const handle = yield* requireHandleById(handleId);
  const slot = yield* RcMap.get(coordinator.slots, prepared.workingDirectory).pipe(
    Effect.provideService(Scope.Scope, handle.scope),
  );
  yield* slot.withPermit(
    executeFirstTurn(handleId, restored !== undefined).pipe(
      Effect.flatMap((result) => completeHandle(handleId, result)),
    ),
  );
});

/** An older record of a worker that never ran does not say so. Its session is just not there. */
const explainMissingSession = Effect.fn("Subagents.explainMissingSession")(function* (
  sessions: CakeSessionRuntimes["Service"],
  error: SubagentError,
  status: SubagentRecord["status"],
  { runtime: { cwd, sessionDir, sessionId } }: CakeSessionRuntimeAcquireOptions,
) {
  if (status === "complete" || !sessionId) return yield* error;
  const saved = yield* sessions
    .catalogEntry({ workingDirectory: cwd, sessionDirectory: sessionDir }, sessionId)
    .pipe(asError("restore"));
  return yield* saved
    ? error
    : new SubagentError({
        operation: error.operation,
        message: `${noConversation} (${error.message})`,
      });
});

export const startPrepared = Effect.fn("Subagents.startPrepared")(function* (
  prepared: PreparedTask,
  anchorPartId: string,
  notifyOnCompletion: boolean,
  restored?: SubagentRecord,
  transcriptExpected = false,
  activate: Effect.Effect<void> = Effect.void,
) {
  const coordinator = yield* SubagentCoordinator;
  const environment = yield* SubagentEnvironment;
  const sessions = yield* CakeSessionRuntimes;
  const application = yield* ApplicationState;
  const cakeTools = yield* workerCakeTools(prepared.resolvedModel.integration);
  // Forwarded refs are readable only through the cake tool, which this worker cannot call.
  if (
    !cakeTools &&
    !restored &&
    (prepared.input.inputRefs?.length || prepared.input.messageRefs?.length)
  )
    return yield* new SubagentError({
      operation: "start",
      message:
        "This worker's integration cannot call Cake tools, so it cannot read inputRefs or messageRefs. Put the needed content in the task text instead.",
    });
  const location = yield* environment.location(prepared.workingDirectory).pipe(asError("start"));
  const handleId = restored?.handleId ?? SubagentHandleId.make(crypto.randomUUID());
  const terminal =
    restored !== undefined && restored.status !== "queued" && restored.status !== "running";
  /** It ended before its first turn, so it has no session to open. */
  const neverStarted = terminal && restored.unstartedTask !== undefined;
  const lazy =
    terminal &&
    (restored.completionDisposition === "notified" || restored.completionDisposition === "waited");
  const scope = yield* Scope.make();
  const todoLink = {
    kind: "subagent" as const,
    parentSessionId: prepared.parent.parentSessionId,
    handleId,
    title: subagentTaskTitle(prepared.input.task),
  };
  let attached = false;
  return yield* Effect.gen(function* () {
    if (!restored && prepared.todoScope && prepared.input.todoId)
      attached = yield* attachExisting(prepared.todoScope, prepared.input.todoId, todoLink).pipe(
        asError("start"),
      );
    const completion = yield* Deferred.make<SubagentResult, SubagentError>();
    const acquireParent = yield* Effect.cachedWithTTL(
      Effect.suspend(() => sessions.acquire(prepared.parent.options)).pipe(
        Effect.provideService(Scope.Scope, scope),
        asError("start"),
      ),
      (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    );
    const parentHandle = lazy ? undefined : yield* acquireParent;
    const parentMessage = ({ text, blocked }: ParentMessage) =>
      prepared.parent.runEffect(
        acquireParent.pipe(
          Effect.flatMap((parent) =>
            parent.submit({
              turnId: crypto.randomUUID(),
              delivery: "follow-up",
              text: `Message from subagent ${shortId(handleId)} (${prepared.input.task.slice(0, 500)}):\n\n${text}\n\n${blocked ? blockedSubagent : "Reply through this subagent's handle if a response is needed."}`,
              attachments: [],
              markdown: true,
              internal: {
                _tag: "AgentUpdate",
                update: {
                  id: crypto.randomUUID(),
                  text,
                  source: {
                    title: subagentTaskTitle(prepared.input.task),
                    href: subagentLink(prepared.parent.parentSessionId, handleId),
                    ...(blocked ? { blocked: true as const } : null),
                  },
                },
              },
            }),
          ),
          asError("messageParent"),
          Effect.asVoid,
        ),
      );
    const recipientSessionId =
      restored?.privateSessionId ?? prepared.sessionId ?? crypto.randomUUID();
    const bindings = yield* Effect.serviceOption(SessionBindingStorage);
    const forked =
      Option.isSome(bindings) &&
      (yield* bindings.value.get(recipientSessionId).pipe(asError("start")))?.fork !== undefined;
    const attachmentAccess = cakeTools
      ? prepared.parent.attachments?.(prepared.parent.parentSessionId, recipientSessionId)
      : undefined;
    const inputReferences =
      restored?.inputReferences ??
      (yield* forwardInputs(attachmentAccess, prepared.input.inputRefs));
    const messageAccess = cakeTools ? prepared.parent.messages?.(recipientSessionId) : undefined;
    const messageReferences = yield* forwardMessages(
      messageAccess,
      restored?.messageReferences ?? prepared.input.messageRefs,
    );
    const tools = !cakeTools
      ? []
      : attachmentAccess || messageAccess
        ? [...new Set([...prepared.tools, "cake"])]
        : prepared.tools;
    const persisted =
      restored && (!lazy || neverStarted)
        ? yield* sessions
            .catalogEntry(
              {
                workingDirectory: location.workingDirectory,
                sessionDirectory: restored?.privateSessionDirectory ?? location.sessionDirectory,
              },
              recipientSessionId,
            )
            .pipe(asError("restore"))
        : undefined;
    const cakeChat = prepared.parent.options.profile._tag === "CakeChatSession";
    const readOnly = cakeChat && !prepared.input.allowMutations;
    // A context fork, even one without history, works in a checkout of its own.
    const contextFork =
      prepared.input.projectPath !== undefined &&
      prepared.workingDirectory !== prepared.input.projectPath;
    const minimal = readOnly && !contextFork;
    const projectReads =
      cakeTools && readOnly && prepared.input.projectPath
        ? prepared.parent.options.subagentProjectReads?.(prepared.input.projectPath, () =>
            Effect.map(SubscriptionRef.get(coordinator.state), ({ handles }) =>
              (handles.get(handleId)?.recovery.pendingInputs ?? []).map(({ turnId }) => turnId),
            ),
          )
        : undefined;
    const assignmentTurnId = crypto.randomUUID();
    const dialogue = yield* workerCapture(
      prepared.parent.parentSessionId,
      prepared.parent.options.dialogue?.projectChatId,
      handleId,
      todoLink.title,
      restored && !restored.unstartedTask
        ? undefined
        : {
            turnId: restored?.unstartedTask?.turnId ?? assignmentTurnId,
            task: prepared.input.task,
          },
    );
    const runtimeOptions: CakeSessionRuntimeAcquireOptions = {
      ...(dialogue ? { dialogue } : null),
      profile: { _tag: "SubagentSession" },
      checkExecution: Effect.gen(function* () {
        const state = yield* SubscriptionRef.get(coordinator.state);
        if (
          workerResolutionFenced(state, prepared.parent.parentSessionId) ||
          !state.handles.has(handleId)
        )
          return yield* new SubagentError({
            operation: "admit",
            message: "The worker is not available for execution",
          });
      }),
      runtime: {
        initialConfiguration: {
          ...(prepared.resolvedModel.integration
            ? { integration: prepared.resolvedModel.integration }
            : null),
          ...(prepared.resolvedModel.options ? { options: prepared.resolvedModel.options } : null),
          provider: prepared.resolvedModel.provider,
          modelId: prepared.resolvedModel.modelId,
          thinkingLevel: prepared.resolvedModel.thinkingLevel,
          fastMode: prepared.input.fastMode,
          ...(prepared.input.preset ? { preset: prepared.input.preset } : null),
        },
        cwd: location.workingDirectory,
        agentDir: location.agentDirectory,
        sessionDir: restored?.privateSessionDirectory ?? location.sessionDirectory,
        newSession:
          !forked && persisted === undefined && (neverStarted || (!lazy && !transcriptExpected)),
        sessionId: recipientSessionId,
        auxiliary: true,
        ...(projectReads ? { projectReads } : null),
        ...(minimal
          ? projectReads
            ? null
            : {
                hasSharedInputs: () =>
                  prepared.parent.runEffect(
                    SubscriptionRef.get(coordinator.state).pipe(
                      Effect.map(({ handles }) => {
                        const current = handles.get(handleId);
                        return Boolean(
                          current?.inputReferences.length || current?.messageReferences.length,
                        );
                      }),
                    ),
                  ),
              }
          : {
              personalInstructions: async () =>
                personalInstructions(application.snapshot(), "delegated"),
            }),
        // Nobody can compact a background worker by hand, so it never inherits the
        // user's Project Session auto-compact choice.
        alwaysAutoCompact: true,
        ...(prepared.input.projectPath
          ? {
              projectInvestigation: true,
              allowMutations: prepared.input.allowMutations,
            }
          : { tools: [...tools] }),
        ...(readOnly ? { readOnly } : null),
        messageParent: parentMessage,
        // A fork sends the same request as its parent, so it needs what shaped that request.
        ...(forked ? { forkSourceDirectory: prepared.parent.options.runtime.sessionDir } : null),
        // The parent knows a to-do only by its short ID, and names it so in the task.
        ...(forked || projectReads
          ? { sessionReferences: prepared.parent.options.runtime.sessionReferences }
          : null),
        slashCommands: [],
        isolatedSystemPrompt: minimal
          ? readOnlySubagentSystemPrompt({ cakeTools, projectReads: projectReads !== undefined })
          : prepared.input.projectPath
            ? undefined
            : cakeChat
              ? operationsSystemPrompt({ cakeTools })
              : systemPrompt(prepared.input, cakeTools),
        requestUi: async () => undefined,
        fastMode: {
          get: () => prepared.input.fastMode,
          set: async () => undefined,
        },
      },
    };
    const allowedCakeOperations: string[] = [];
    if (attachmentAccess) {
      runtimeOptions.runtime.attachmentReferenceControl = attachmentAccess.control;
      allowedCakeOperations.push("attachments.list", "attachments.read");
    }
    if (messageAccess) {
      runtimeOptions.runtime.messageReferenceControl = messageAccess.control;
      allowedCakeOperations.push("messages.read");
    }
    runtimeOptions.runtime.allowedCakeOperations = allowedCakeOperations;
    const assignment = forked
      ? `${prepared.input.instructions}\n\nTask:\n${prepared.input.task}`
      : prepared.parent.options.profile._tag === "CakeChatSession" && prepared.input.instructions
        ? `Assignment guidance (subject to your ${prepared.input.allowMutations ? "scoped mutation-mode" : "investigation-only"} system instructions):\n${prepared.input.instructions}\n\nTask:\n${prepared.input.task}`
        : prepared.input.task;
    const initialInputs: readonly RuntimeRecoveryInput[] = restored?.pendingInputs ?? [
      {
        turnId: assignmentTurnId,
        text: yield* delegatedMessage(
          withMessageReferences(
            withInputReferences(
              prepared.background ? `${prepared.background}\n\n${assignment}` : assignment,
              inputReferences,
            ),
            messageReferences,
          ),
          prepared.parent.parentSessionId,
          prepared.parent.options.profile._tag === "CakeChatSession"
            ? "CakeChatSession"
            : "ProjectSession",
          prepared.parent.workingDirectory,
          prepared.parent.options.runtime.sessionDir,
        ),
        delivery: "prompt",
        attachments: [],
        markdown: false,
        // A context fork shows its task, without what Cake says around it.
        ...(prepared.sessionId
          ? {
              internal: {
                _tag: "UserWithReminders" as const,
                text: assignment,
                userText: prepared.input.task,
                notices: [],
              },
            }
          : null),
      },
    ];
    const hydrate = lazy
      ? yield* Effect.cachedWithTTL(
          Effect.gen(function* () {
            const current = (yield* SubscriptionRef.get(coordinator.state)).handles.get(handleId);
            if (!current || current.runtimeHandle) return;
            const parentRuntime = yield* acquireParent;
            const runtimeHandle = neverStarted
              ? undefined
              : yield* sessions.acquire(runtimeOptions).pipe(
                  Effect.provideService(Scope.Scope, scope),
                  asError("restore"),
                  Effect.catch((error) =>
                    explainMissingSession(sessions, error, current.status, runtimeOptions),
                  ),
                );
            const snapshot = runtimeHandle
              ? yield* runtimeHandle.snapshot().pipe(asError("restore"))
              : { parts: [], streaming: false };
            const result = yield* snapshotResult(
              { ...current, ...(runtimeHandle ? { runtimeHandle } : null) },
              snapshot,
              current.status,
              current.error,
            ).pipe(Effect.provideService(CakeSessionRuntimes, sessions));
            yield* SubscriptionRef.update(coordinator.state, (state) =>
              updateHandle(state, handleId, (value) => ({
                ...value,
                parentRuntime,
                ...(runtimeHandle ? { runtimeHandle } : null),
                result,
                parts: result.parts,
                usage: result.usage,
                activityRevision: value.activityRevision + 1,
              })),
            );
            yield* Deferred.succeed(completion, result);
          }).pipe(Effect.withSpan("Subagents.hydrate")),
          (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
        )
      : undefined;
    const handle: SubagentHandleState = {
      handleId,
      hydrate,
      recovery: restored ?? {
        handleId,
        privateSessionId: recipientSessionId,
        privateSessionDirectory: location.sessionDirectory,
        parentSessionId: prepared.parent.parentSessionId,
        parentProfile:
          prepared.parent.options.profile._tag === "CakeChatSession"
            ? "CakeChatSession"
            : "ProjectSession",
        parentWorkingDirectory: prepared.parent.workingDirectory,
        parentSessionDirectory: prepared.parent.options.runtime.sessionDir,
        anchorPartId,
        workingDirectory: prepared.workingDirectory,
        ...(prepared.input.projectPath ? { projectPath: prepared.input.projectPath } : null),
        task: prepared.input.task,
        ...(prepared.input.instructions === undefined
          ? null
          : { instructions: prepared.input.instructions }),
        allowMutations: prepared.input.allowMutations,
        resolvedModel: prepared.resolvedModel,
        ...(prepared.input.preset ? { preset: prepared.input.preset } : null),
        fastMode: prepared.input.fastMode,
        tools,
        inputReferences,
        messageReferences,
        continuation: prepared.input.continuation,
        notifyOnCompletion,
        completionId: crypto.randomUUID(),
        completionDisposition: notifyOnCompletion ? "pending" : "waited",
        status: "queued",
        pendingInputs: initialInputs,
        ...(initialInputs[0] ? { unstartedTask: initialInputs[0] } : null),
        runInputIds: initialInputs.map(({ turnId }) => turnId),
      },
      privateSessionId: recipientSessionId,
      parentSessionId: prepared.parent.parentSessionId,
      anchorPartId,
      workingDirectory: prepared.workingDirectory,
      projectPath: prepared.input.projectPath,
      task: prepared.input.task,
      resolvedModel: prepared.resolvedModel,
      tools,
      instructions: prepared.input.instructions,
      fastMode: prepared.input.fastMode,
      scope,
      inputAdmission: yield* Semaphore.make(1),
      completion,
      runtimeOptions,
      parentRuntime: parentHandle,
      attachmentAccess,
      inputReferences,
      messageAccess,
      messageReferences,
      status: restored?.status ?? "queued",
      ...(restored?.error === undefined ? null : { error: restored.error }),
      ...(restored?.failurePhase === undefined ? null : { failurePhase: restored.failurePhase }),
      activityRevision: 0,
      streaming: false,
      parts: [],
      waiters: 0,
      completionDisposition:
        restored?.completionDisposition ?? (notifyOnCompletion ? "pending" : "waited"),
    };
    yield* claimHandle(handle);
    if (!lazy) yield* checkpoint(handleId);
    // Named once at admission; restored handles keep their saved title (or preview fallback).
    if (!restored) yield* Queue.offer(coordinator.titleRequests, handleId);
    const hydration =
      restored && !lazy && !neverStarted
        ? yield* sessions.acquire(runtimeOptions).pipe(
            Effect.provideService(Scope.Scope, scope),
            asError("restore"),
            Effect.tap((runtimeHandle) =>
              mutateHandle(handleId, (value) => ({ ...value, runtimeHandle })),
            ),
            Effect.result,
          )
        : undefined;
    const savedFailure = terminal && restored.status !== "complete";
    if (
      terminal &&
      (neverStarted || (hydration && (hydration._tag === "Success" || savedFailure)))
    ) {
      // Failure before Pi saved a transcript still has a durable outcome. Don't
      // replace the original error/abort with the error from opening that transcript.
      const snapshot =
        hydration?._tag === "Success"
          ? yield* hydration.success.snapshot().pipe(asError("restore"))
          : { parts: [], streaming: false };
      const result = {
        ...(yield* snapshotResult(
          hydration?._tag === "Success" ? { ...handle, runtimeHandle: hydration.success } : handle,
          snapshot,
          restored.status,
          restored.error,
        )),
        ...(restored.failurePhase ? { failurePhase: restored.failurePhase } : null),
      };
      yield* mutateHandle(handleId, (value) => ({
        ...value,
        result,
        parts: result.parts,
        usage: result.usage,
        streaming: false,
        completionDisposition:
          restored.completionDisposition === "pending"
            ? "notifying"
            : restored.completionDisposition,
      }));
      yield* checkpoint(handleId);
      yield* Deferred.succeed(completion, result);
    }
    const resume =
      hydration?._tag === "Failure" && !savedFailure
        ? failHandle(handleId, Cause.fail(hydration.failure))
        : terminal
          ? deliverCompletion(handleId, restored.completionId)
          : executeInitial(handleId, prepared, restored);
    const worker = activate.pipe(Effect.andThen(resume)).pipe(
      Effect.matchCauseEffect({
        onSuccess: () => Effect.void,
        onFailure: (cause) => failHandle(handleId, cause),
      }),
    );
    if (!lazy) yield* FiberMap.run(coordinator.fibers, handleId, worker);
    if (prepared.parent.options.profile._tag === "CakeChatSession") {
      const expiry = yield* Effect.sleep(HANDLE_LIFETIME).pipe(
        Effect.andThen(expireWhenIdle(handleId)),
        Effect.forkIn(coordinator.scope),
      );
      yield* Scope.addFinalizer(
        scope,
        Effect.withFiber((fiber) =>
          fiber.id === expiry.id ? Effect.void : Fiber.interrupt(expiry),
        ),
      );
    }
    const receipt: SubagentStartReceipt = {
      continuation: prepared.input.continuation,
      handleId,
      task: prepared.input.task,
      status: "queued",
      fastMode: prepared.input.fastMode,
      resolvedModel: prepared.resolvedModel,
    };
    if (prepared.input.projectPath)
      Object.assign(receipt, { projectPath: prepared.input.projectPath });
    return { handleId, receipt };
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isFailure(exit)
        ? SubscriptionRef.update(coordinator.state, (state) => removeHandle(state, handleId)).pipe(
            Effect.andThen(FiberMap.remove(coordinator.fibers, handleId)),
            Effect.andThen(Scope.close(scope, Exit.void)),
            Effect.andThen(
              attached && prepared.todoScope && prepared.input.todoId
                ? detachAdmission(prepared.todoScope, prepared.input.todoId, todoLink).pipe(
                    Effect.orDie,
                  )
                : Effect.void,
            ),
          )
        : Effect.void,
    ),
  );
});
