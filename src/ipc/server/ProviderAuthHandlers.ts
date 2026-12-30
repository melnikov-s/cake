import { Effect, Option } from "effect";
import { ActivityHistory } from "../../services/storage/ActivityHistory";
import { SessionChatError } from "../../contracts/conversations/conversation-data";
import { ClientEvents } from "../../services/clients/ClientEvents";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import { authenticateProvider } from "../../domain/model-preferences/integration-models";
import type { AuthenticationInteraction } from "../../integration-sdk";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { ProviderAuthRpc } from "../protocol/ProviderAuthRpc";
import { RendererConnection } from "../protocol/RendererConnectionMiddleware";

/** The requesting transport connection, not the last observer of a session, owns the dialog. */
const login = Effect.fn("ProviderAuth.login")(function* (
  provider: string,
  authType: "api_key" | "oauth",
  integration?: string,
  sessionId?: string,
) {
  const requests = yield* RendererRequestCoordinator;
  const clientEvents = yield* ClientEvents;
  const history = yield* Effect.serviceOption(ActivityHistory);
  const { connectionId } = yield* RendererConnection;
  const adapterContext = yield* Effect.context<RendererRequestCoordinator>();
  const runAdapter = Effect.runPromiseWith(adapterContext);
  const requestScopeId = `provider-settings:${connectionId}:${crypto.randomUUID()}`;
  let authorizationUrl: string | undefined;
  const interaction: AuthenticationInteraction = {
    request: (request) =>
      runAdapter(
        requests.requestUiForConnection(connectionId, requestScopeId, {
          ...request,
          message:
            request.kind === "manual_code" && authorizationUrl
              ? `${request.message}\n\nSign-in URL: ${authorizationUrl}\nIf your browser cannot reach the server's callback address, copy the final redirect URL and paste it here.`
              : request.message,
          title: `Provider authentication · ${integration && integration !== "pi" ? `${integration} · ` : ""}${provider}`,
        }),
        { signal: request.signal },
      ),
    notify: (notice) => {
      if (notice.type === "auth_url") authorizationUrl = notice.url;
      const message = {
        type: "provider-auth-notice" as const,
        provider,
        notice,
        ...(sessionId ? { sessionId } : null),
        ...(integration && integration !== "pi" ? { integration } : null),
      };
      // Never persist provider codes, login URLs, callback parameters or SDK notices.
      if (
        sessionId &&
        Option.isSome(history) &&
        (notice.type === "auth_url" || notice.type === "device_code")
      )
        history.value.record({
          id: `provider-auth:${requestScopeId}`,
          kind: "notification",
          title: "Provider authentication",
          detail: "Open Settings → Providers to continue authentication on this device.",
          sessionId,
        });
      if (!clientEvents.sendTo(connectionId, message))
        throw new Error("The initiating client disconnected during provider authentication");
      // Pi's callback server stays on the backend. The initiating device displays
      // URLs and codes; Pi's manual_code prompt handles redirect URLs where supported.
    },
  };
  yield* authenticateProvider(integration, provider, "login", { authType, interaction });
});

const sessionOwner = Effect.fn("ProviderAuth.sessionOwner")(function* (sessionId: string) {
  const sessions = yield* CakeSessionRuntimes;
  const snapshot = yield* Effect.scoped(
    sessions.acquireSession(sessionId).pipe(Effect.flatMap((session) => session.snapshot())),
  );
  return snapshot.integration;
});

const asSessionError = (operation: "login" | "logout") =>
  Effect.mapError(
    (error: { readonly message: string }) =>
      new SessionChatError({ operation, message: error.message }),
  );

export const providerAuthHandlers = ProviderAuthRpc.of({
  "models.login": ({ provider, authType, integration }) => login(provider, authType, integration),
  "models.logout": ({ provider, integration }) =>
    authenticateProvider(integration, provider, "logout"),
  "sessionChats.login": Effect.fn("Rpc.sessionChats.login")(({ provider, authType, sessionId }) =>
    Effect.gen(function* () {
      yield* login(provider, authType, yield* sessionOwner(sessionId), sessionId);
    }).pipe(asSessionError("login")),
  ),
  "sessionChats.logout": Effect.fn("Rpc.sessionChats.logout")(({ provider, sessionId }) =>
    Effect.gen(function* () {
      yield* authenticateProvider(yield* sessionOwner(sessionId), provider, "logout");
    }).pipe(asSessionError("logout")),
  ),
});
