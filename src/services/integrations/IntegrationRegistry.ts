import { Context, Effect, Schema, type Scope } from "effect";
import type { CakeIntegration, IntegrationDescriptor } from "../../integration-sdk";
import type { CakeSessionRuntimeAcquireOptions } from "../integrations/CakeSessionRuntimes";

export class IntegrationUnavailable extends Schema.TaggedError<IntegrationUnavailable>()(
  "IntegrationUnavailable",
  {
    integration: Schema.String,
    message: Schema.String,
  },
) {}

type SessionFactory = (
  options: CakeSessionRuntimeAcquireOptions,
  scope: Scope.Scope,
) => CakeIntegration;
export class IntegrationRegistry extends Context.Service<
  IntegrationRegistry,
  {
    readonly list: () => Effect.Effect<readonly IntegrationDescriptor[]>;
    readonly get: (id?: string) => Effect.Effect<CakeIntegration, IntegrationUnavailable>;
    readonly forSession: (
      id: string,
      options: CakeSessionRuntimeAcquireOptions,
      scope: Scope.Scope,
    ) => Effect.Effect<CakeIntegration, IntegrationUnavailable>;
    readonly has: (id: string) => Effect.Effect<boolean>;
    readonly register: (
      integration: CakeIntegration,
    ) => Effect.Effect<void, IntegrationUnavailable>;
    readonly remove: (id: string) => Effect.Effect<void, IntegrationUnavailable>;
    readonly onRemove: (
      close: (id: string) => Effect.Effect<void>,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("cake/services/integrations/IntegrationRegistry") {}

export function makeIntegrationRegistry(
  builtin: CakeIntegration & { readonly forSession?: SessionFactory },
) {
  const installed = new Map<string, CakeIntegration>([[builtin.id, builtin]]);
  const closeSessions = new Set<(id: string) => Effect.Effect<void>>();
  const get = Effect.fn("IntegrationRegistry.get")(function* (id = builtin.id) {
    const integration = installed.get(id);
    if (!integration)
      return yield* new IntegrationUnavailable({
        integration: id,
        message: `Integration unavailable: ${id}. Reinstall it to access this session.`,
      });
    return integration;
  });
  return IntegrationRegistry.of({
    list: () =>
      Effect.sync(() =>
        Array.from(installed.values(), ({ id, name, capabilities }) => ({
          id,
          name,
          ...(capabilities ? { capabilities } : null),
        })),
      ),
    get,
    has: (id) => Effect.sync(() => installed.has(id)),
    forSession: Effect.fn("IntegrationRegistry.forSession")(function* (id, options, scope) {
      const integration = yield* get(id);
      return integration === builtin && builtin.forSession
        ? builtin.forSession(options, scope)
        : integration;
    }),
    register: Effect.fn("IntegrationRegistry.register")(function* (integration) {
      const { id } = integration;
      if (!id.trim() || installed.has(id))
        return yield* new IntegrationUnavailable({
          integration: id,
          message: `Invalid or duplicate integration: ${id}`,
        });
      installed.set(id, integration);
    }),
    onRemove: (close) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          closeSessions.add(close);
        }),
        () =>
          Effect.sync(() => {
            closeSessions.delete(close);
          }),
      ),
    remove: Effect.fn("IntegrationRegistry.remove")(function* (id) {
      if (id === builtin.id)
        return yield* new IntegrationUnavailable({
          integration: id,
          message: "The built-in integration cannot be removed.",
        });
      const integration = yield* get(id);
      installed.delete(id);
      yield* Effect.forEach(closeSessions, (close) => close(id), { discard: true });
      const dispose = integration.dispose?.bind(integration);
      if (dispose)
        yield* Effect.tryPromise({
          try: dispose,
          catch: (error) =>
            new IntegrationUnavailable({
              integration: id,
              message: `Removed ${id}; shutdown failed: ${String(error)}`,
            }),
        });
    }),
  });
}
