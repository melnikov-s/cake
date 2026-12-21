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
interface LiveSessions {
  readonly count: (id: string) => number;
  readonly close: (id: string) => Effect.Effect<void>;
}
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
    /** Swap in a new instance (or register one), then close the old instance's live
     * sessions and dispose it. `has(id)` stays true throughout, so bound sessions never
     * appear unavailable; their observers end cleanly and reopen on the new instance. */
    readonly replace: (integration: CakeIntegration) => Effect.Effect<void, IntegrationUnavailable>;
    readonly remove: (id: string) => Effect.Effect<void, IntegrationUnavailable>;
    /** Say why a known ID is not registered, instead of asking the user to reinstall it. */
    readonly explainMissing: (id: string, message: string) => Effect.Effect<void>;
    /** Live sessions of the given integration, e.g. for an update warning. */
    readonly activeSessions: (id: string) => Effect.Effect<number>;
    /** The session service reports and closes live sessions of a retired (removed or
     * replaced) integration instance. */
    readonly attachSessions: (sessions: LiveSessions) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("cake/services/integrations/IntegrationRegistry") {}

export function makeIntegrationRegistry(
  builtin: CakeIntegration & { readonly forSession?: SessionFactory },
) {
  const installed = new Map<string, CakeIntegration>([[builtin.id, builtin]]);
  const missing = new Map<string, string>();
  const sessions = new Set<LiveSessions>();
  const get = Effect.fn("IntegrationRegistry.get")(function* (id = builtin.id) {
    const integration = installed.get(id);
    if (!integration)
      return yield* new IntegrationUnavailable({
        integration: id,
        message:
          missing.get(id) ??
          `Integration unavailable: ${id}. Install it in Settings → Integrations to use it.`,
      });
    return integration;
  });
  const builtinUnchanged = (id: string) =>
    new IntegrationUnavailable({
      integration: id,
      message: "The built-in integration cannot be removed or replaced.",
    });
  // The registry entry has already changed: close the old instance's sessions first,
  // then dispose it. A disposal failure is reported but does not undo the change.
  const retire = Effect.fn("IntegrationRegistry.retire")(function* (
    integration: CakeIntegration,
    label: string,
  ) {
    const { id } = integration;
    yield* Effect.forEach(sessions, (live) => live.close(id), { discard: true });
    const dispose = integration.dispose?.bind(integration);
    if (dispose)
      yield* Effect.tryPromise({
        try: dispose,
        catch: (error) =>
          new IntegrationUnavailable({
            integration: id,
            message: `${label} shutdown failed: ${String(error)}`,
          }),
      });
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
    explainMissing: (id, message) =>
      Effect.sync(() => {
        missing.set(id, message);
      }),
    attachSessions: (live) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          sessions.add(live);
        }),
        () =>
          Effect.sync(() => {
            sessions.delete(live);
          }),
      ),
    activeSessions: (id) =>
      Effect.sync(() => Array.from(sessions, (live) => live.count(id)).reduce((a, b) => a + b, 0)),
    replace: Effect.fn("IntegrationRegistry.replace")(function* (integration) {
      const { id } = integration;
      if (id === builtin.id) return yield* builtinUnchanged(id);
      const previous = installed.get(id);
      installed.set(id, integration);
      if (previous) yield* retire(previous, `Updated ${id}; previous instance`);
    }),
    remove: Effect.fn("IntegrationRegistry.remove")(function* (id) {
      if (id === builtin.id) return yield* builtinUnchanged(id);
      const integration = yield* get(id);
      installed.delete(id);
      yield* retire(integration, `Removed ${id};`);
    }),
  });
}
