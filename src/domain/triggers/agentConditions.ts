import { Effect, Option, Schema } from "effect";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import type { AgentTriggerCondition } from "../../contracts/triggers/agent-triggers";
import { TriggerCondition } from "../../contracts/triggers/trigger-data";
import { IntegrationRegistry } from "../../services/integrations/IntegrationRegistry";
import { isRemoteWorkspace } from "../../services/integrations/remoteWorkspace";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import type { PlanUsages } from "../../services/integrations/PlanUsages";
import type { PiModels } from "../../services/pi/PiModels";
import type { PlanLimits } from "../../services/plan-limits/PlanLimits";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { SessionBindingStorage } from "../../services/storage/SessionBindingStorage";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";
import * as metadata from "../project-sessions/projectSessionMetadata";
import * as sessionReferences from "../project-sessions/sessionReferences";
import { findPlan, plans } from "./plans";

/** What reading and validating a trigger needs beyond a session's own services. */
export type TriggerServices = IntegrationRegistry | PiModels | PlanLimits | PlanUsages;

export const sessionTitle = Effect.fn("Triggers.sessionTitle")(function* (sessionId: string) {
  if (sessionId === CAKE_CHAT_SESSION_ID) return "Cake Chat";
  if (isCakeChatSessionId(sessionId)) {
    const project = (yield* ApplicationState)
      .snapshot()
      .projects.find((item) => projectChatSessionId(item.path) === sessionId);
    return project ? `${project.name} / Project Chat` : "Project Chat";
  }
  return yield* metadata.lookup({ sessionId }).pipe(
    Effect.map((session) => session.title),
    Effect.orElseSucceed(() => "Session"),
  );
});

/** Whether agents of an integration work on this computer, with a shell of their own. */
const worksHere = Effect.fn("Triggers.worksHere")(function* (integration: string) {
  const found = yield* (yield* IntegrationRegistry).get(integration).pipe(Effect.option);
  return Option.isSome(found) && !isRemoteWorkspace(found.value);
});

/**
 * Where a session's own agent can run commands, or undefined if it can't. A check never does more
 * than its agent could.
 */
export const commandDirectory = Effect.fn("Triggers.commandDirectory")(function* (
  sessionId: string,
  directory: string,
) {
  if (isCakeChatSessionId(sessionId)) {
    const chat = yield* (yield* CakeSessionRuntimes).acquireSession(sessionId);
    const { integration = "pi" } = yield* chat.snapshot();
    return (yield* worksHere(integration)) ? directory : undefined;
  }
  const bindings = yield* Effect.serviceOption(SessionBindingStorage);
  const binding = Option.isSome(bindings) ? yield* bindings.value.get(sessionId) : undefined;
  const { fork, integration = "pi" } = { ...binding };
  return !fork?.readOnly && (yield* worksHere(integration)) ? directory : undefined;
}, Effect.scoped);

/** The agent asked for a condition that cannot be watched. The message tells it what to do. */
class TriggerConditionError extends Schema.TaggedError<TriggerConditionError>()(
  "TriggerConditionError",
  { reason: Schema.Literals(["unknown-plan", "no-command-access"]), message: Schema.String },
) {}

export const resolveCondition = Effect.fn("Triggers.resolveCondition")(function* (
  when: AgentTriggerCondition,
  caller: { readonly sessionId?: string; readonly commandDirectory?: string },
) {
  const watched = Effect.fnUntraced(function* (reference: string) {
    const sessionId = yield* sessionReferences.resolve(reference, caller.sessionId);
    return { sessionId, title: yield* sessionTitle(sessionId) };
  });
  switch (when.type) {
    case "plan-limit-hit":
    case "plan-limit-reset": {
      const known = yield* plans();
      const plan = findPlan(known, when.plan);
      if (!plan)
        return yield* new TriggerConditionError({
          reason: "unknown-plan",
          message: `Cake can't see the limits of ${when.plan}. It can see those of: ${known.map(({ name }) => name).join(", ") || "no plan yet"}.`,
        });
      return when.type === "plan-limit-hit"
        ? TriggerCondition.cases.PlanLimitHit.make({ plan })
        : TriggerCondition.cases.PlanLimitReset.make({ plan });
    }
    case "session-finished":
      return TriggerCondition.cases.SessionFinished.make({
        session: yield* watched(when.sessionId),
      });
    case "session-merged":
      return TriggerCondition.cases.SessionMerged.make({
        session: yield* watched(when.sessionId),
      });
    case "group-finished":
      return TriggerCondition.cases.GroupFinished.make({
        name: when.name,
        sessions: yield* Effect.forEach(when.sessionIds, watched, { concurrency: 4 }),
      });
    case "check":
      if (!caller.commandDirectory)
        return yield* new TriggerConditionError({
          reason: "no-command-access",
          message:
            "A custom check runs commands, which you can't do yourself. Ask a session that can.",
        });
      return TriggerCondition.cases.Check.make({
        script: when.script,
        directory: caller.commandDirectory,
        everySeconds: when.everySeconds,
      });
  }
});
