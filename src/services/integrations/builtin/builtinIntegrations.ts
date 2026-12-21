import type { CakeIntegration } from "../../../integration-sdk";

/** An official integration that ships inside Cake. Everything except `load` is static, so
 * Cake can list it while it is off without evaluating any of its code. */
export interface BuiltinIntegration {
  /** Permanent: the saved choice and existing sessions refer to it. */
  readonly id: string;
  readonly name: string;
  /** One line under the name in Settings. */
  readonly description: string;
  /** Called only once the user turns it on, and on later starts while it stays on. Use a dynamic
   * `import()` of the adapter; a static import would load it for everyone. The adapter exports a
   * factory because Node caches modules: turning it off and on again needs a fresh instance. */
  readonly load: () => Promise<{ readonly default: () => CakeIntegration }>;
}

/** Official integrations, in the order Settings lists them. All are off until the user turns them
 * on. Add an entry only when its adapter works; see docs/development/integrations.md. */
export const builtinIntegrations: readonly BuiltinIntegration[] = [];
