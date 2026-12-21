import { Effect, Option, type Scope } from "effect";
import {
  cakeDefaultModelConfiguration,
  coordinatorModelCatalog,
} from "../../contracts/model-presets/cake-model-selection";
import type { ChatConfiguration, UiPart } from "../../contracts/conversations/session-contract";
import { DiscussionSessionError } from "../../contracts/discussion-sessions/discussion-session-data";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
  type SessionRuntimeError,
  type SessionRuntimeTarget,
} from "../../services/integrations/CakeSessionRuntimes";
import { PiModels } from "../../services/pi/PiModels";
import type { DiscussionParentContext } from "../../services/pi/runtime/sidecar-runtime";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { cakeModelCatalog } from "../model-presets/cake-model-selection";

/**
 * The integration that owns a parent conversation. Side chats always run on local Pi,
 * so only this tells them whether the parent exposes a native Pi session file.
 * Unbound or unreadable bindings keep the original Pi behavior.
 */
export const parentIntegration = Effect.fn("DiscussionParentContext.parentIntegration")(function* (
  sessionId: string,
) {
  const storage = yield* Effect.serviceOption(SessionBindingStorage);
  if (Option.isNone(storage)) return "pi";
  const binding = yield* storage.value.get(sessionId).pipe(Effect.orElseSucceed(() => undefined));
  return binding && !binding.deleted ? binding.integration : "pi";
});

const projected = (
  sessionId: string,
  integration: string,
  parts: ReadonlyArray<UiPart>,
): DiscussionParentContext => ({
  _tag: "Projected",
  transcript: { sessionId, integration, parts },
});

/** Only a missing integration extension falls back; a Pi read failure stays a failure. */
const isUnsupported = (error: SessionRuntimeError) =>
  error.operation === "reviewParentContext" && error.message.includes("does not support");

/**
 * Reads the parent conversation a side chat projects before each turn.
 *
 * A Pi parent keeps its native session-file projection. Any other integration is
 * projected from Cake's transcript: the live snapshot when the parent is already open,
 * otherwise cold history, so a side-chat turn never starts a remote parent.
 */
export const read = Effect.fn("DiscussionParentContext.read")(function* <E, R>(parent: {
  readonly target: Pick<
    SessionRuntimeTarget,
    "workingDirectory" | "sessionId" | "sessionDirectory"
  >;
  /** Opens a Pi parent through its composed Project Session profile. */
  readonly acquire: Effect.Effect<CakeSessionHandle, E, R | Scope.Scope>;
}): Effect.fn.Return<
  DiscussionParentContext,
  E | SessionRuntimeError,
  R | Scope.Scope | CakeSessionRuntimes
> {
  const { target } = parent;
  const integration = yield* parentIntegration(target.sessionId);
  if (integration === "pi") {
    const handle = yield* parent.acquire;
    const context = yield* handle.reviewParentContext().pipe(
      Effect.map(Option.some),
      Effect.catchIf(isUnsupported, () => Effect.succeedNone),
    );
    if (Option.isSome(context)) return { _tag: "PiSession", context: context.value };
    const snapshot = yield* handle.snapshot();
    return projected(target.sessionId, snapshot.integration ?? integration, snapshot.parts);
  }
  const sessions = yield* CakeSessionRuntimes;
  const cold = sessions
    .inspect(target)
    .pipe(
      Effect.map((preview) =>
        projected(target.sessionId, preview.integration ?? integration, preview.parts),
      ),
    );
  if (!(yield* sessions.hasCurrent(target))) return yield* cold;
  return yield* sessions.acquireCurrent(target).pipe(
    Effect.flatMap((handle) => handle.snapshot()),
    Effect.map((snapshot) =>
      projected(target.sessionId, snapshot.integration ?? integration, snapshot.parts),
    ),
    // The parent closed between the check and the lease; its history is still readable.
    Effect.catch(() => cold),
  );
});

/**
 * A non-Pi parent's model is not a local Pi model, so its new side chat starts on the
 * local Pi default, as permanent chats do. Fails before any thread is stored when no
 * signed-in local Pi model is available.
 */
export const localSideChatModel = Effect.fn("DiscussionParentContext.localSideChatModel")(
  function* (integration: string) {
    const unavailable = (detail: string) =>
      new DiscussionSessionError({
        operation: "start",
        message: `Side chats run locally on Pi, and this chat runs on ${integration}. ${detail} Choose a signed-in Pi model as a default preset in Settings → Models, then try again.`,
      });
    const catalog = coordinatorModelCatalog(cakeModelCatalog((yield* ApplicationState).snapshot()));
    const selection = cakeDefaultModelConfiguration(catalog);
    if (!selection) return yield* unavailable("No local Pi model preset is configured.");
    const models = yield* Effect.serviceOption(PiModels);
    if (Option.isSome(models))
      yield* models.value
        .resolve(selection)
        .pipe(
          Effect.mapError(() =>
            unavailable(
              `The local Pi model ${selection.provider}/${selection.modelId} is unavailable or signed out.`,
            ),
          ),
        );
    return selection satisfies ChatConfiguration;
  },
);
