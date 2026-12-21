import { Effect, Option } from "effect";
import type { CakeIntegration } from "../../integration-sdk";
import { IntegrationRegistry } from "./IntegrationRegistry";

/** A cloud/remote agent: declared, or implied by supplying its own workspace service. */
export const isRemoteWorkspace = (
  integration: Pick<CakeIntegration, "capabilities" | "workspace">,
): boolean =>
  integration.capabilities?.remoteWorkspace === true || integration.workspace !== undefined;

/** Publishes the implied capability so descriptors, snapshots and summaries agree with the host. */
export const withRemoteWorkspaceDefault = <Integration extends CakeIntegration>(
  integration: Integration,
): Integration =>
  isRemoteWorkspace(integration) && integration.capabilities?.remoteWorkspace !== true
    ? { ...integration, capabilities: { ...integration.capabilities, remoteWorkspace: true } }
    : integration;

/** Unknown or unavailable integrations are not remote; their sessions cannot start anyway. */
export const remoteWorkspaceIntegration = Effect.fn("Integrations.remoteWorkspace")(function* (
  id: string | undefined,
) {
  if (!id || id === "pi") return false;
  const registry = yield* Effect.serviceOption(IntegrationRegistry);
  if (Option.isNone(registry)) return false;
  return yield* registry.value.get(id).pipe(
    Effect.map(isRemoteWorkspace),
    Effect.orElseSucceed(() => false),
  );
});
