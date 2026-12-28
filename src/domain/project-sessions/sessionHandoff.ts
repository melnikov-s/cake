import { Clock, Effect } from "effect";
import type { ChatConfiguration } from "../../contracts/conversations/session-contract";
import { ProjectSessionError } from "../../contracts/project-sessions/project-session-data";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { remoteWorkspaceIntegration } from "../../services/integrations/remoteWorkspace";
import { selection } from "../../services/integrations/session";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { RuntimeRecoveryStorage } from "../../services/storage/RuntimeRecoveryStorage";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { handoffChain } from "../../services/storage/sessionHandoffChain";
import { cakeModelCatalog } from "../model-presets/cake-model-selection";
import { requireLaunchModel } from "../model-presets/launch-model";
import { prepareHandoffDialogue } from "./handoffDialogue";
import { prepareOwnership, finishOwnership } from "./handoffOwnership";
import { SessionCatalogChanges } from "../../services/session-catalogs/SessionCatalogChanges";
import { asError, lookupWithLocation } from "./projectSessionMetadata";
import { acquireTarget } from "./projectSessionOperations";

const refuse = (message: string) => new ProjectSessionError({ operation: "handoff", message });

/** No automatic Continue or synthetic transcript row. The first explicit input uses
 * the new binding; opening it reconstructs the inherited context from the originals. */
export const handoff = Effect.fn("ProjectSessions.handoff")(
  function* (input: { readonly sessionId: string; readonly configuration: ChatConfiguration }) {
    const sourceId = input.sessionId;
    const bindings = yield* SessionBindingStorage;
    const families = yield* SessionFamilyStorage;
    const runtimes = yield* CakeSessionRuntimes;
    const recovery = yield* RuntimeRecoveryStorage;
    const integration = input.configuration.integration ?? "pi";
    const destination = yield* (yield* IntegrationRegistry).get(integration);
    const resolved = yield* requireLaunchModel(
      input.configuration,
      cakeModelCatalog((yield* ApplicationState).snapshot()),
    );
    const configuration = { ...input.configuration, ...resolved };
    if (yield* remoteWorkspaceIntegration(integration))
      return yield* refuse("Hand off to an integration in the same local workspace.");
    const { session, location } = yield* lookupWithLocation({ sessionId: sourceId });
    if (
      session.resolved ||
      session.familyId ||
      session.remoteWorkspace ||
      session.running ||
      session.integrationUnavailable
    )
      return yield* refuse(
        "Hand off an idle, active local Project Session outside a Session Family.",
      );
    if ((session.integration ?? "pi") === integration)
      return yield* refuse("Choose a different integration to hand off.");
    if (session.handoff && session.handoff.currentSessionId !== sourceId)
      return yield* refuse("That session was already handed off.");
    const handle = yield* acquireTarget(location, sourceId, false);
    const sessionId = crypto.randomUUID();
    return yield* bindings.withAdmission(
      sourceId,
      "handoff",
      Effect.gen(function* () {
        const chain = yield* handoffChain(sourceId);
        const { workingDirectory, sessionDirectory } = location;
        const assertIdle = Effect.fn("ProjectSessions.assertHandoffIdle")(function* () {
          const status = yield* runtimes.currentStatus({ ...location, sessionId: sourceId });
          const journal = yield* recovery.get(sourceId);
          const row = yield* bindings.get(sourceId);
          const switching = (yield* handle.modelSwitchStatus())?.status;
          if (
            status?.streaming ||
            status?.writing ||
            status?.pending ||
            handle.backgroundWork?.() ||
            journal?.inputs.length ||
            journal?.background === "running" ||
            row?.pendingTurns?.length ||
            row?.fork?.readOnly ||
            switching === "switching" ||
            switching === "accepted" ||
            (yield* handle.currentTurnIds()).length ||
            (yield* handle.pendingMessages(true)).items.length
          )
            return yield* refuse(
              "Finish or stop active work and send or remove queued messages before handing off.",
            );
        });
        yield* assertIdle();
        yield* prepareHandoffDialogue(chain.sessionIds, location.projectPath);
        const create = destination.create?.bind(destination);
        const nativeRef = create
          ? yield* Effect.tryPromise({
              try: () => create({ sessionId, workingDirectory, model: selection(configuration) }),
              catch: (reason) => refuse(String(reason)),
            })
          : sessionId;
        if (!nativeRef)
          return yield* refuse("The integration returned an empty session reference.");
        yield* families.withMemberLock(
          sourceId,
          Effect.gen(function* () {
            const { session: source } = yield* lookupWithLocation({ sessionId: sourceId });
            if (
              source.resolved ||
              source.familyId ||
              source.running ||
              source.workingDirectory !== workingDirectory
            )
              return yield* refuse("The session changed during handoff. Retry when idle.");
            yield* assertIdle();
            yield* prepareOwnership(source, sessionId);
            // The binding is the single commit point. Before it the source owns the work;
            // afterwards both IDs reject admissions until workflow recovery finishes.
            const bound = yield* bindings.bindUnique({
              sessionId,
              integration,
              nativeRef,
              workingDirectory,
              sessionDirectory,
              configuration,
              name: source.title,
              createdAt: yield* Clock.currentTimeMillis,
              handoffFrom: sourceId,
              handoffPending: true,
              ...(integration === "pi" ? { awaitingTranscript: true } : null),
            });
            if (bound.sessionId !== sessionId)
              return yield* refuse("That native session is already attached.");
            yield* finishOwnership(sourceId, sessionId);
            yield* (yield* SessionCatalogChanges).publish({
              _tag: "ProjectSessionsTransitioned",
              projectPath: source.projectPath,
              resolved: false,
              sessions: [...chain.sessionIds, sessionId].map((id) => ({
                sessionId: id,
                workingDirectory,
              })),
            });
          }).pipe(Effect.uninterruptible),
        );
        return { sessionId };
      }),
    );
  },
  Effect.scoped,
  asError("handoff"),
);
