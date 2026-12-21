import { transform } from "esbuild";
import { Effect, Predicate, Schema } from "effect";
import {
  IntegrationCapabilities,
  IntegrationPluginError,
} from "../../../contracts/integrations/plugins";
import type { CakeIntegration } from "../../../integration-sdk";
import { withRemoteWorkspaceDefault } from "../remoteWorkspace";

export const pluginId = Schema.NonEmptyString.check(Schema.isPattern(/^[a-z][a-z0-9._-]{0,127}$/));
const method = Schema.declare(Predicate.isFunction);
const optionalMethod = Schema.optionalKey(method);
const contract = Schema.Struct({
  id: pluginId,
  name: Schema.NonEmptyString,
  capabilities: Schema.optionalKey(IntegrationCapabilities),
  open: method,
  create: optionalMethod,
  initialize: optionalMethod,
  dispose: optionalMethod,
  workspace: optionalMethod,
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
    }),
  ),
});

// Only the static surface is knowable before calling the trusted implementation.
// Read each declared field once inside the module's error boundary. Bind methods
// to their original receiver so classes with private state also work.
const integration = Schema.declare<CakeIntegration>(
  (value): value is CakeIntegration => Schema.is(contract)(value),
  { title: "a CakeIntegration default export (id, name, open)" },
);

export const failure = (cause: unknown) =>
  new IntegrationPluginError({ message: cause instanceof Error ? cause.message : String(cause) });

/** Standalone ESM: type imports disappear, node: imports resolve normally. No build,
 * temporary project, dependency install, or re-read of mutable workspace code. */
export const loadIntegration = Effect.fn("IntegrationPlugins.load")(function* (source: string) {
  return yield* Effect.tryPromise({
    try: async () => {
      const { code } = await transform(source, { loader: "ts", format: "esm", platform: "node" });
      // A reinstall must not reuse the previous (disposed) namespace.
      const url = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}#${crypto.randomUUID()}`;
      const namespace = await import(/* @vite-ignore */ url);
      const exported: unknown = namespace.default;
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
          "Expected a CakeIntegration default export with a valid id, name, open and optional capabilities.",
        );
      return withRemoteWorkspaceDefault(candidate);
    },
    catch: failure,
  });
});
