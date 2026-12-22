import { pathToFileURL } from "node:url";
import { Schema } from "effect";
import { IntegrationIcon } from "../contracts/integrations/icons";
import type { BuiltinIntegration } from "../services/integrations/builtin/builtinIntegrations";

const Fixtures = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      description: Schema.String,
      icon: Schema.optionalKey(IntegrationIcon),
      /** Absolute path of an ES module that default-exports an integration factory. */
      module: Schema.String,
    }),
  ),
);

/** Local smoke tests replace the shipped catalogue, so users never see a placeholder entry. */
export function builtinIntegrationSmokeFixture(
  env: NodeJS.ProcessEnv,
): readonly BuiltinIntegration[] | undefined {
  const fixtures = env.CAKE_SMOKE_BUILTIN_INTEGRATIONS;
  if (env.CAKE_ELECTRON_SMOKE !== "1" || !fixtures) return undefined;
  return Schema.decodeUnknownSync(Fixtures)(fixtures).map(({ module, ...entry }) => ({
    ...entry,
    load: () => import(/* @vite-ignore */ pathToFileURL(module).href),
  }));
}
