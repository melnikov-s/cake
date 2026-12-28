import type { IntegrationIcon } from "../../../contracts/integrations/icons";
import type { CakeIntegration, IntegrationHistory } from "../../../integration-sdk";
import antigravityIcon from "./antigravity/antigravity-icon.png?inline";
import claudeIcon from "./claude/claude-icon.png?inline";

/** An official integration that ships inside Cake. Everything except `load` is static, so
 * Cake can list it while it is off without evaluating any of its code. */
export interface BuiltinIntegration {
  /** Permanent: the saved choice and existing sessions refer to it. */
  readonly id: string;
  readonly name: string;
  /** Names the program on the model button. A Pi session can run a Claude model too. */
  readonly agentName?: string;
  /** One line under the name in Settings. */
  readonly description: string;
  /** Listed here, not in the adapter, so sessions keep it while the integration is off. */
  readonly icon?: IntegrationIcon;
  /** Called only once the user turns it on, and on later starts while it stays on. Use a dynamic
   * `import()` of the adapter; a static import would load it for everyone. The adapter exports a
   * factory because Node caches modules: turning it off and on again needs a fresh instance. */
  readonly load: () => Promise<{ readonly default: () => CakeIntegration }>;
  /** Reads saved sessions while the integration is off or cannot start. Called only when the
   * user looks at one, so it must not start or load the agent itself. `dataDir` is the
   * integration's private directory. */
  readonly readHistory?: (dataDir: string) => Promise<IntegrationHistory>;
}

/** Official integrations, in the order Settings lists them. All are off until the user turns them
 * on. Add an entry only when its adapter works; see docs/development/integrations.md. */
export const builtinIntegrations: readonly BuiltinIntegration[] = [
  {
    id: "cake.claude",
    name: "Claude",
    agentName: "Claude Code",
    description: "Runs sessions on your installed Claude Code, with your own sign-in and settings.",
    // Claude's own mark, from https://claude.ai/favicon.svg.
    icon: { mimeType: "image/png", data: claudeIcon.slice(claudeIcon.indexOf(",") + 1) },
    load: () => import("./claude/adapter"),
    readHistory: async (dataDir) => {
      const { claudeHistory } = await import("./claude/history");
      return claudeHistory(process.env, () => dataDir);
    },
  },
  {
    id: "cake.codex",
    name: "Codex",
    agentName: "Codex",
    description:
      "Runs local sessions on your installed Codex CLI, with your Codex sign-in and tools.",
    icon: "terminal",
    load: () => import("./codex/adapter"),
  },
  {
    id: "cake.antigravity",
    name: "Antigravity",
    agentName: "Antigravity",
    description:
      "Runs sessions on your installed Antigravity CLI, with your own sign-in and settings.",
    icon: {
      mimeType: "image/png",
      data: antigravityIcon.slice(antigravityIcon.indexOf(",") + 1),
    },
    load: () => import("./antigravity/adapter"),
    readHistory: async (dataDir) => {
      const { antigravityHistory } = await import("./antigravity/history");
      return antigravityHistory(process.env, () => dataDir);
    },
  },
];
