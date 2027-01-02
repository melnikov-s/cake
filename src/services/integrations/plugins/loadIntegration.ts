import { transform } from "esbuild";
import { Effect, Option, Predicate, Schema } from "effect";
import { IntegrationIcon } from "../../../contracts/integrations/icons";
import {
  IntegrationCapabilities,
  IntegrationPluginError,
} from "../../../contracts/integrations/plugins";
import { SessionActivityKind } from "../../../contracts/conversations/session-read";
import type {
  CakeImageIntegration,
  CakeIntegration,
  CakeVoiceIntegration,
} from "../../../integration-sdk";
import type { BuiltinIntegration } from "../builtin/builtinIntegrations";
import { withRemoteWorkspaceDefault } from "../remoteWorkspace";
import { unusableIcon, usableIcon } from "./integrationIcons";

export const pluginId = Schema.NonEmptyString.check(Schema.isPattern(/^[a-z][a-z0-9._-]{0,127}$/));
const method = Schema.declare(Predicate.isFunction);
const optionalMethod = Schema.optionalKey(method);
const contract = Schema.Struct({
  id: pluginId,
  name: Schema.NonEmptyString,
  capabilities: Schema.optionalKey(IntegrationCapabilities),
  open: optionalMethod,
  commands: optionalMethod,
  voices: Schema.optionalKey(
    Schema.Struct({
      list: method,
      speak: method,
      download: optionalMethod,
      remove: optionalMethod,
    }),
  ),
  images: Schema.optionalKey(Schema.Struct({ list: method, generate: method })),
  create: optionalMethod,
  initialize: optionalMethod,
  dispose: optionalMethod,
  workspace: optionalMethod,
  planUsage: optionalMethod,
  tokenUsage: optionalMethod,
  reportsPlanLimits: Schema.optionalKey(Schema.Boolean),
  models: Schema.optionalKey(
    Schema.Struct({
      catalog: method,
      validate: optionalMethod,
      authenticate: optionalMethod,
      inherit: optionalMethod,
    }),
  ),
  history: Schema.optionalKey(
    Schema.Struct({
      inspect: method,
      page: optionalMethod,
      listMessages: optionalMethod,
      readMessage: optionalMethod,
      fork: optionalMethod,
      discover: optionalMethod,
      receipt: optionalMethod,
      transcriptFile: optionalMethod,
      omits: Schema.optionalKey(Schema.Array(SessionActivityKind)),
    }),
  ),
});

// Only the static surface is knowable before calling the trusted implementation.
// Read each declared field once inside the module's error boundary. Bind methods
// to their original receiver so classes with private state also work.
type Exported = CakeIntegration | CakeVoiceIntegration | CakeImageIntegration;
const integration = Schema.declare<Exported>(
  (value): value is Exported =>
    Schema.is(contract)(value) &&
    (value.open !== undefined || value.voices !== undefined || value.images !== undefined),
  { title: "a CakeIntegration default export (id, name, open)" },
);

/** Voices or image models without an agent. The registry offers no sessions for it, so nothing calls `open`. */
const asIntegration = (loaded: Exported): LoadedIntegration =>
  "open" in loaded
    ? loaded
    : {
        ...loaded,
        noAgent: true,
        open: () => Promise.reject(new Error(`${loaded.name} has no agent.`)),
      };

/** `icon` is one Cake can show. An unusable one is dropped and explained, never an error. */
export interface LoadedIntegration extends CakeIntegration {
  readonly iconError?: string;
  readonly noAgent?: boolean;
}
const declaredIcon = (exported: {
  readonly icon?: unknown;
}): Pick<LoadedIntegration, "icon" | "iconError"> | undefined => {
  try {
    // Read once: a getter can throw, or answer differently the next time.
    const declared = exported.icon;
    if (declared === undefined) return undefined;
    const icon = Schema.decodeUnknownOption(IntegrationIcon)(declared).pipe(
      Option.map(usableIcon),
      Option.getOrUndefined,
    );
    if (icon) return { icon };
  } catch {
    // As unusable as a wrong value.
  }
  return { iconError: unusableIcon };
};

export const failure = (cause: unknown) =>
  new IntegrationPluginError({ message: cause instanceof Error ? cause.message : String(cause) });

const evaluate = (load: () => Promise<{ readonly default?: unknown }>) =>
  Effect.tryPromise({
    try: async (): Promise<LoadedIntegration> => {
      const { default: exported } = await load();
      if (!Predicate.isObject(exported))
        throw new Error("Expected a CakeIntegration default export.");
      const candidate: unknown = Object.fromEntries(
        Object.keys(contract.fields).flatMap((key) => {
          const value = exported[key];
          return value === undefined
            ? []
            : [[key, Predicate.isFunction(value) ? value.bind(exported) : value]];
        }),
      );
      if (!Schema.is(integration)(candidate))
        throw new Error(
          "Expected a CakeIntegration default export with a valid id, name, open, voices or images, and optional capabilities.",
        );
      return {
        ...withRemoteWorkspaceDefault(asIntegration(candidate)),
        ...declaredIcon(exported),
      };
    },
    catch: failure,
  });

/** Standalone ESM: type imports disappear, node: imports resolve normally. No build,
 * temporary project, dependency install, or re-read of mutable workspace code. */
export const loadIntegration = Effect.fn("IntegrationPlugins.load")(function* (source: string) {
  return yield* evaluate(async () => {
    const { code } = await transform(source, { loader: "ts", format: "esm", platform: "node" });
    // A reinstall must not reuse the previous (disposed) namespace.
    const url = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}#${crypto.randomUUID()}`;
    return import(/* @vite-ignore */ url);
  });
});

/** A built-in is an ordinary module file inside the app, not a `data:` URL, so it can import npm
 * dependencies that locate themselves with `import.meta.url`. */
export const loadBuiltin = Effect.fn("IntegrationPlugins.loadBuiltin")(function* ({
  id,
  name,
  load,
}: BuiltinIntegration) {
  const integration = yield* evaluate(async () => ({ default: (await load()).default() }));
  if (integration.id !== id)
    return yield* failure(`Expected integration ${id}, got ${integration.id}`);
  // One name whether it is on or off.
  return { ...integration, name };
});
