import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface CakePaths {
  home: string;
  piAgent: string;
  piSessions: string;
  piResolvedSessions: string;
  /** Holds the folders of the sessions below, one for each kind. */
  piCakeSessions: string;
  piReviewSessions: string;
  piWidgetSessions: string;
  piSubagentSessions: string;
  /** The sessions of global Cake Chat, and its old Pi Durable history. */
  cakeChat: string;
  state: string;
  prompts: string;
  /** Widget templates that every chat and session can use, one folder each. */
  widgetTemplates: string;
  sessionFamilies: string;
  resolvedProjectMetadata: string;
  artifacts: string;
  reviews: string;
  worktrees: string;
  /** Images that messages link to, copied from checkouts that Cake deleted. */
  savedImages: string;
  /** Images that agents made with images.generate. */
  generatedImages: string;
  /** Private writable directories for installed integrations (`<id>`, mode 0700). */
  integrationData: string;
  /** Retained host operational logs, not Pi transcripts. */
  logs: string;
  /** One appended output log per Managed Worktree's lifecycle commands. */
  worktreeLogs: string;
  cache: string;
}

export interface ResolveCakePathsOptions {
  env?: NodeJS.ProcessEnv;
  homeDirectory?: string;
  /** Resolved by the Pi adapter at the host composition boundary. */
  piAgentDirectory: string;
}

/** The single authority for Cake-owned durable and disposable filesystem locations. */
export function resolveCakePaths(options: ResolveCakePathsOptions): CakePaths {
  const env = options.env ?? process.env;
  const homeDirectory = options.homeDirectory ?? homedir();
  const home = resolve(env.CAKE_HOME || join(homeDirectory, ".cake"));
  const piAgent = resolve(options.piAgentDirectory);
  const state = join(home, "state");
  return {
    home,
    piAgent,
    piSessions: join(piAgent, "sessions"),
    piResolvedSessions: join(piAgent, "resolved-sessions"),
    // GUI-specific Pi sidecars are not primary project sessions or configuration.
    piCakeSessions: join(home, "pi"),
    piReviewSessions: join(home, "pi", "review-sessions"),
    piWidgetSessions: join(home, "pi", "widget-sessions"),
    piSubagentSessions: join(home, "pi", "subagent-sessions"),
    cakeChat: join(home, "pi", "global-chat"),
    state,
    prompts: join(home, "prompts"),
    widgetTemplates: join(home, "widget-templates"),
    sessionFamilies: join(state, "session-families.json"),
    resolvedProjectMetadata: join(state, "resolved-project-metadata"),
    artifacts: join(state, "artifacts"),
    reviews: join(state, "reviews"),
    worktrees: join(state, "worktrees.json"),
    savedImages: join(state, "saved-images"),
    generatedImages: join(state, "generated-images"),
    integrationData: join(state, "integration-data"),
    logs: join(home, "logs"),
    worktreeLogs: join(home, "logs", "worktrees"),
    cache: join(home, "cache"),
  };
}
