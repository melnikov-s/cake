import type { ExplicitCakeModelSelection } from "../model-presets/cake-model-selection";
import type { CatalogModel, IntegrationCatalogInfo } from "./catalog";

/** What an agent may learn about the integrations that are turned on, never their accounts. */
export interface IntegrationModelControl {
  list(signal: AbortSignal): Promise<readonly { readonly id: string; readonly name: string }[]>;
  /** By ID, or by a name that only one of them has. */
  catalog(
    integration: string,
    signal: AbortSignal,
  ): Promise<{ readonly info: IntegrationCatalogInfo; readonly models: readonly CatalogModel[] }>;
  /** Fails if a session could not start on exactly this selection. */
  check(selection: ExplicitCakeModelSelection, signal: AbortSignal): Promise<void>;
}
