import { CakeSessionRuntimes } from "../../services/pi/CakeSessionRuntimes";
import { Effect, type Scope } from "effect";
import type { CakeOperationImageContent } from "../../contracts/agent/cake-operation";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import { BackendRecovery } from "../../services/startup/BackendRecovery";
import type { PiSessionError } from "../../services/pi/CakeSessionRuntimes";
import type { Envelope, ToolSuccess } from "../../local-cli/protocol";
import type { CakeChatRuntimeServices } from "./cakeChatRuntime";
import { CakeChatConfiguration } from "../../services/pi-durable/CakeChatConfiguration";
import { CakeChatError } from "../../contracts/cake-chats/cake-chat-data";
import { cakeChatControlTools } from "../../contracts/application/window-control-definitions";
import { acquireTarget } from "./cakeChatOperations";

/** Reuse an assembled runtime, or reconstruct its ordinary shared configuration after restart. */
export const acquireAvailable = Effect.fn("CakeChats.acquireAvailable")(function* (
  sessionId: string,
) {
  const sessions = yield* CakeSessionRuntimes;
  return yield* sessions
    .acquireSession(sessionId)
    .pipe(
      Effect.catchTag("PiSessionError", (error) =>
        error.operation === "acquireSession" && error.message.includes("has not been assembled")
          ? acquireConfigured(sessionId)
          : Effect.fail(new CakeChatError({ operation: error.operation, message: error.message })),
      ),
    );
});

/** Messaging and recovery can open a permanent chat without first visiting its renderer surface. */
const acquireConfigured = Effect.fn("CakeChats.acquireConfigured")(function* (sessionId: string) {
  const configuration = yield* Effect.serviceOption(CakeChatConfiguration);
  if (configuration._tag === "None")
    return yield* new CakeChatError({
      operation: "acquire",
      message: "Permanent chat configuration is unavailable",
    });
  return yield* acquireTarget(
    { sessionId, tools: cakeChatControlTools() },
    false,
    configuration.value,
  );
});

type LocalCliServices = BackendRecovery | CakeChatRuntimeServices;

export const callToolFromCli = Effect.fn("LocalCli.callTool")(function* (
  envelope: Envelope,
): Effect.fn.Return<ToolSuccess, CakeChatError | PiSessionError, LocalCliServices | Scope.Scope> {
  yield* (yield* BackendRecovery).awaitReady();
  // Reuse the full-control catalog with unaffiliated dispatch, not this Session's authority.
  const catalog = yield* acquireAvailable(CAKE_CHAT_SESSION_ID);
  const command = envelope.command ?? "help";
  const invocation = yield* catalog.callCakeTool(command, envelope.input ?? {}, "cli");
  const images = invocation.content.filter(
    (item): item is CakeOperationImageContent => item.type === "image",
  );
  return {
    ok: true,
    command,
    result: invocation.json,
    ...(images.length ? { images } : null),
  };
});
