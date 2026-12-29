import {
  Context,
  Deferred,
  Duration,
  Effect,
  Option,
  RcMap,
  Ref,
  type Scope,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { modelAcceptsImages } from "../../contracts/models/model-input";
import { SubagentError, SubagentHandleId } from "../../contracts/subagents/subagent-data";
import type {
  OpenWidgetBuilder,
  WidgetBuilderModel,
  WidgetBuilderSession,
  WidgetBuildOutcome,
  WidgetBuildRequest,
  WidgetBuildResult,
} from "../../contracts/widgets/widget-builder";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
  type CakeSessionRuntimeAcquireOptions,
} from "../../services/integrations/CakeSessionRuntimes";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { ApplicationState } from "../../services/storage/ApplicationState";
import type { SubagentRecord } from "../../services/storage/SubagentStorage";
import { SubagentCoordinator, updateHandle } from "../../services/subagents/SubagentCoordinator";
import { SubagentEnvironment } from "../../services/subagents/SubagentEnvironment";
import { cakeModelCatalog } from "../model-presets/cake-model-selection";
import { requireLaunchModel } from "../model-presets/launch-model";
import { listIntegrationModels } from "../model-preferences/integration-models";
import { jobResult, runBackgroundJob } from "./backgroundJobs";
import { asSubagentError as asError } from "./subagent-error-message";
import { completeHandle, jsonValue } from "./subagentCompletion";
import { withUpdate } from "./subagentExecution";
import { checkpoint, mutateHandle, requireHandleById } from "./subagentHandleState";
import { abort } from "./subagentLifetime";
import type { SubagentParentRuntime } from "./subagentTaskPreparation";

/** Cake ends a tool call after 5 minutes. The build goes on, so the call answers before that. */
export const WidgetCallWait = Context.Reference<Duration.Duration>(
  "cake/domain/subagents/WidgetCallWait",
  { defaultValue: () => Duration.seconds(240) },
);
const SLOTS = "widget-builds";

const reportPart = (text: string) =>
  jsonValue({
    id: "widget-build-report",
    kind: "text",
    role: "assistant",
    text,
    status: "complete",
  } satisfies UiPart);

/** Refuses the chosen model before anything starts. It is never replaced by another one. */
const requireBuilder = Effect.fn("WidgetBuilds.requireBuilder")(function* (
  selection: WidgetBuildRequest<unknown>["model"],
) {
  const { preset: _promptFile, ...configuration } = yield* requireLaunchModel(
    selection,
    cakeModelCatalog((yield* ApplicationState).snapshot()),
  ).pipe(asError("model"));
  const id = configuration.integration ?? "pi";
  const integration = yield* (yield* IntegrationRegistry).get(id).pipe(asError("model"));
  const refuse = (message: string) =>
    new SubagentError({
      operation: "model",
      message: `${message} Nothing was started, and Cake did not switch to another model.`,
    });
  if (!integration.capabilities?.onlyHostTools)
    return yield* refuse(
      `${integration.name} can’t build widgets for other chats: it doesn’t let Cake take away its agent’s own tools.`,
    );
  const models = yield* listIntegrationModels(id).pipe(asError("model"));
  const row = models.find(
    (model) => model.provider === configuration.provider && model.id === configuration.modelId,
  );
  const name = row?.name ?? (configuration.modelId || `${integration.name}’s default model`);
  if (
    !integration.capabilities.attachments ||
    modelAcceptsImages({ models }, configuration) === false
  )
    return yield* refuse(
      `${name} can’t see images, and a widget’s builder must check its screenshot.`,
    );
  const model: WidgetBuilderModel = {
    integration: id,
    integrationName: integration.name,
    provider: configuration.provider,
    modelId: configuration.modelId,
    name,
  };
  return { configuration, model };
});

/** Opens the private session of one build. Its tools and prompt are all that it gets. */
const openBuilder = Effect.fn("WidgetBuilds.openBuilder")(function* (
  handleId: SubagentHandleId,
  options: CakeSessionRuntimeAcquireOptions,
  assignment: Parameters<OpenWidgetBuilder>[0],
  opened: (handle: CakeSessionHandle) => void,
) {
  const turns = new Map<string, Deferred.Deferred<string, SubagentError>>();
  const sessions = yield* CakeSessionRuntimes;
  const session = yield* sessions
    .acquire({
      ...options,
      runtime: {
        ...options.runtime,
        isolatedSystemPrompt: assignment.systemPrompt,
        privateTools: assignment.tools,
      },
      onTurnSettled: ({ turnId, outcome, result, message }) => {
        const turn = turns.get(turnId);
        if (!turn) return Effect.void;
        return outcome === "complete"
          ? Deferred.succeed(turn, result?.text ?? "")
          : Deferred.fail(
              turn,
              new SubagentError({
                operation: "build",
                message: message ?? result?.errorMessage ?? "The model stopped before it finished.",
              }),
            );
      },
    })
    .pipe(asError("build"));
  opened(session);
  yield* session.updates.pipe(
    Stream.runForEach((update) =>
      // Compiling and rendering between two turns are part of the build.
      mutateHandle(handleId, (current) => ({ ...withUpdate(current, update), streaming: true })),
    ),
    Effect.exit,
    Effect.andThen(
      Effect.suspend(() =>
        Effect.forEach(turns.values(), (turn) =>
          Deferred.fail(
            turn,
            new SubagentError({
              operation: "build",
              message: "The model’s session ended before it finished.",
            }),
          ),
        ),
      ),
    ),
    Effect.forkScoped,
  );
  return Effect.fn("WidgetBuilds.prompt")(function* (text: string, pngBase64?: string) {
    const turnId = crypto.randomUUID();
    const settled = yield* Deferred.make<string, SubagentError>();
    turns.set(turnId, settled);
    yield* session
      .submit({
        turnId,
        text,
        delivery: "prompt",
        attachments: pngBase64
          ? [{ kind: "image", name: "screenshot.png", mimeType: "image/png", data: pngBase64 }]
          : [],
        markdown: false,
      })
      .pipe(asError("build"));
    return yield* Deferred.await(settled);
  });
});

const interrupted = (record: SubagentRecord) =>
  `${record.title ? `“${record.title}”` : "The widget"} was not built, because Cake restarted meanwhile. Nothing was published. Start the build again if it is still wanted.`;

/**
 * Builds a widget with the model that the caller chose, in a private session of that model's
 * integration. A build that outlasts the call goes on, and its result arrives like a subagent's.
 */
export const buildWidget = Effect.fn("WidgetBuilds.build")(function* <A>(
  request: WidgetBuildRequest<A>,
  parent: SubagentParentRuntime,
  anchorPartId = `subagent-${crypto.randomUUID()}`,
) {
  const { configuration, model } = yield* requireBuilder(request.model);
  const coordinator = yield* SubagentCoordinator;
  const location = yield* (yield* SubagentEnvironment).location().pipe(asError("start"));
  const handleId = SubagentHandleId.make(crypto.randomUUID());
  const privateSessionId = crypto.randomUUID();
  const selection = Struct.pick(configuration, ["provider", "modelId", "thinkingLevel"]);
  const owner = {
    ...(configuration.integration ? { integration: configuration.integration } : null),
    ...(configuration.options ? { options: configuration.options } : null),
  };
  const cakeChat = parent.options.profile._tag === "CakeChatSession";
  const record: SubagentRecord = {
    handleId,
    privateSessionId,
    privateSessionDirectory: location.sessionDirectory,
    parentSessionId: parent.parentSessionId,
    parentProfile: cakeChat ? "CakeChatSession" : "ProjectSession",
    parentWorkingDirectory: parent.workingDirectory,
    parentSessionDirectory: parent.options.runtime.sessionDir,
    anchorPartId,
    workingDirectory: location.workingDirectory,
    task: `Build “${request.title}”`,
    title: request.title.slice(0, 256),
    allowMutations: false,
    resolvedModel: { ...owner, ...selection, requested: "exact", source: "exact", fallbacks: [] },
    fastMode: configuration.fastMode,
    tools: [],
    inputReferences: [],
    messageReferences: [],
    continuation: "resume",
    notifyOnCompletion: true,
    completionId: crypto.randomUUID(),
    completionDisposition: "pending",
    status: "queued",
    pendingInputs: [],
    widgetBuild: {},
  };
  const runtimeOptions: CakeSessionRuntimeAcquireOptions = {
    profile: { _tag: "SubagentSession" },
    runtime: {
      initialConfiguration: { ...owner, ...selection, fastMode: configuration.fastMode },
      cwd: location.workingDirectory,
      agentDir: location.agentDirectory,
      sessionDir: location.sessionDirectory,
      sessionId: privateSessionId,
      newSession: true,
      auxiliary: true,
      readOnly: true,
      alwaysAutoCompact: true,
      slashCommands: [],
      requestUi: async () => undefined,
      fastMode: { get: () => configuration.fastMode, set: async () => undefined },
    },
  };
  let outcome: WidgetBuildOutcome<A> | undefined;
  const build = Effect.fn("WidgetBuilds.work")(function* () {
    const slot = yield* RcMap.get(coordinator.slots, SLOTS);
    yield* slot.withPermit(
      Effect.gen(function* () {
        yield* mutateHandle(handleId, (current) => ({
          ...current,
          status: "running",
          streaming: true,
        }));
        yield* checkpoint(handleId);
        let session: CakeSessionHandle | undefined;
        const context = yield* Effect.context<
          CakeSessionRuntimes | SubagentCoordinator | Scope.Scope
        >();
        const run = Effect.runPromiseWith(context);
        const built = yield* Effect.tryPromise({
          try: (signal) => {
            const open = async (assignment: Parameters<OpenWidgetBuilder>[0]) => {
              const prompt = await run(
                openBuilder(handleId, runtimeOptions, assignment, (handle) => {
                  session = handle;
                }),
                { signal },
              );
              return {
                prompt: (text, pngBase64) => run(prompt(text, pngBase64), { signal }),
              } satisfies WidgetBuilderSession;
            };
            return request.build({ open, model, signal });
          },
          catch: (cause) => cause,
        }).pipe(
          asError("build"),
          Effect.onInterrupt(() => (session ? Effect.ignore(session.abort()) : Effect.void)),
        );
        outcome = built;
        // Kept before the handle completes, so that a restart can still deliver it.
        yield* mutateHandle(handleId, (current) => ({
          ...current,
          recovery: { ...current.recovery, widgetBuild: { report: built.report } },
        }));
      }),
    );
    const { parts, usage } = yield* requireHandleById(handleId);
    yield* completeHandle(handleId, {
      ...jobResult(record),
      status: "complete",
      parts: [...parts.slice(-9_999), reportPart(outcome?.report ?? "")],
      ...(usage === undefined ? null : { usage }),
    });
  }, Effect.scoped);
  yield* runBackgroundJob({
    record,
    parent,
    runtimeOptions,
    parts: [],
    stopped: "The build was stopped.",
    work: build,
  });
  const { completion } = yield* requireHandleById(handleId);
  const wait = (change: 1 | -1) =>
    SubscriptionRef.modify(coordinator.state, (state) => {
      const current = state.handles.get(handleId);
      // A finished build belongs to this call. Until then, giving up leaves it to be delivered.
      if (current?.result) return [true, state] as const;
      return [
        false,
        updateHandle(state, handleId, (value) => ({ ...value, waiters: value.waiters + change })),
      ] as const;
    });
  const callWait = yield* WidgetCallWait;
  const finished = yield* Effect.acquireUseRelease(
    wait(1),
    () => Deferred.await(completion).pipe(Effect.timeoutOption(callWait)),
    () => Effect.void,
  ).pipe(
    Effect.onInterrupt(() =>
      Effect.gen(function* () {
        if (yield* Ref.get(coordinator.shuttingDown)) return;
        yield* abort(parent.parentSessionId, handleId, undefined, "parent").pipe(Effect.ignore);
      }),
    ),
  );
  const result = Option.isSome(finished)
    ? finished.value
    : (yield* wait(-1))
      ? yield* Deferred.await(completion)
      : undefined;
  if (!result) return { status: "building", handleId, model } satisfies WidgetBuildResult<A>;
  if (result.status !== "complete" || !outcome)
    return yield* new SubagentError({
      operation: "build",
      message:
        result.status === "aborted"
          ? "The build was stopped. Nothing was published."
          : `${model.name} could not build it: ${result.error ?? "unknown error"}`,
    });
  return { status: "complete", value: outcome.value } satisfies WidgetBuildResult<A>;
});

/** Delivers what a build published before a restart. An unfinished one is reported, not repeated. */
export const resumeWidgetBuild = Effect.fn("WidgetBuilds.resume")(function* (
  record: SubagentRecord,
  parent: SubagentParentRuntime,
  activate: Effect.Effect<void>,
) {
  const { handleId, widgetBuild, privateSessionId, resolvedModel } = record;
  yield* runBackgroundJob({
    record,
    parent,
    runtimeOptions: {
      profile: { _tag: "SubagentSession" },
      runtime: {
        ...parent.options.runtime,
        initialConfiguration: { ...resolvedModel, fastMode: record.fastMode },
        cwd: record.workingDirectory,
        sessionDir: record.privateSessionDirectory ?? parent.options.runtime.sessionDir,
        sessionId: privateSessionId,
      },
    },
    parts: [],
    stopped: "The build was stopped.",
    activate,
    work: () =>
      completeHandle(handleId, {
        ...jobResult(record),
        ...(widgetBuild?.report
          ? { status: "complete" as const, parts: [reportPart(widgetBuild.report)] }
          : { status: "error" as const, parts: [], error: interrupted(record) }),
      }),
  });
});
