import { Context, Effect, Queue, Schema, Stream, type Scope } from "effect";
import type {
  CakeIntegration,
  IntegrationDescriptor,
  IntegrationHistory,
  IntegrationImages,
  IntegrationVoices,
} from "../../integration-sdk";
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
export type IntegrationReader = Pick<CakeIntegration, "id" | "capabilities" | "history">;
/** Without an agent, for one that only adds voices or image models, nothing may offer or open its sessions. */
type RegisteredIntegration = CakeIntegration & { readonly noAgent?: boolean };
export interface VoiceSource {
  readonly id: string;
  readonly name: string;
  readonly voices: IntegrationVoices;
}
export interface ImageSource {
  readonly id: string;
  readonly name: string;
  readonly images: IntegrationImages;
}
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
    /** Integrations that offer voices, now and after every change. */
    readonly voiceSources: () => Stream.Stream<readonly VoiceSource[]>;
    /** Integrations that offer image models, with or without an agent. */
    readonly imageSources: () => Effect.Effect<readonly ImageSource[]>;
    readonly register: (
      integration: RegisteredIntegration,
    ) => Effect.Effect<void, IntegrationUnavailable>;
    /** Swap in a new instance (or register one), then close the old instance's live
     * sessions and dispose it. `has(id)` stays true throughout, so bound sessions never
     * appear unavailable; their observers end cleanly and reopen on the new instance. */
    readonly replace: (
      integration: RegisteredIntegration,
    ) => Effect.Effect<void, IntegrationUnavailable>;
    readonly remove: (id: string) => Effect.Effect<void, IntegrationUnavailable>;
    /** Say why a known ID is not registered, instead of asking the user to reinstall it. */
    readonly explainMissing: (id: string, message: string) => Effect.Effect<void>;
    /** Whether sessions of this integration can run, now and after every change. */
    readonly availability: (id: string) => Stream.Stream<boolean>;
    /** Lets a known ID that is not registered still show its sessions. Loaded on first use. */
    readonly keepReadable: (
      id: string,
      history: () => Promise<IntegrationHistory>,
    ) => Effect.Effect<void>;
    /** What can read this integration's sessions, even while they cannot run. */
    readonly reader: (id: string) => Effect.Effect<IntegrationReader, IntegrationUnavailable>;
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
  const installed = new Map<string, RegisteredIntegration>([[builtin.id, builtin]]);
  const missing = new Map<string, string>();
  const readers = new Map<string, () => Promise<IntegrationHistory>>();
  const watchers = new Set<() => void>();
  const changed = () => {
    for (const notify of watchers) notify();
  };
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
    if (integration.noAgent)
      return yield* new IntegrationUnavailable({
        integration: id,
        message: `${integration.name} has no agent, so it can’t run sessions.`,
      });
    return integration;
  });
  /** `read` now and after every change of what is installed. */
  const watch = <A>(read: () => A) =>
    Stream.callback<A>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const notify = () => Queue.offerUnsafe(queue, read());
          watchers.add(notify);
          notify();
          return notify;
        }),
        (notify) =>
          Effect.sync(() => {
            watchers.delete(notify);
          }),
      ),
    );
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
        [...installed.values()]
          .filter(({ noAgent }) => !noAgent)
          .map(({ id, name, capabilities }) => ({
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
      changed();
    }),
    availability: (id) => watch(() => installed.has(id)).pipe(Stream.changes),
    voiceSources: () =>
      watch(() =>
        [...installed.values()].flatMap(({ id, name, voices }) =>
          voices ? [{ id, name, voices }] : [],
        ),
      ),
    imageSources: () =>
      Effect.sync(() =>
        [...installed.values()].flatMap(({ id, name, images }) =>
          images ? [{ id, name, images }] : [],
        ),
      ),
    keepReadable: (id, history) =>
      Effect.sync(() => {
        readers.set(id, history);
      }),
    reader: Effect.fn("IntegrationRegistry.reader")(function* (id) {
      const load = installed.has(id) ? undefined : readers.get(id);
      if (!load) return yield* get(id);
      return yield* Effect.tryPromise({
        try: async (): Promise<IntegrationReader> => ({ id, history: await load() }),
        catch: (error) =>
          new IntegrationUnavailable({
            integration: id,
            message: `This conversation can’t be read: ${String(error)}`,
          }),
      });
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
      changed();
      if (previous) yield* retire(previous, `Updated ${id}; previous instance`);
    }),
    remove: Effect.fn("IntegrationRegistry.remove")(function* (id) {
      if (id === builtin.id) return yield* builtinUnchanged(id);
      const integration = installed.get(id) ?? (yield* get(id));
      installed.delete(id);
      changed();
      yield* retire(integration, `Removed ${id};`);
    }),
  });
}
