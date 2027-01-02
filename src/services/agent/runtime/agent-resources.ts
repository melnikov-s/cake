import type { SessionRuntimeError } from "../../integrations/CakeSessionRuntimes";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import type { ChatConfiguration } from "../../../contracts/conversations/session-contract";
import type {
  CoordinatorCakeOperations,
  ProjectCakeOperations,
} from "../../../contracts/agent/cake-operation-api";
import type {
  IntegrationHost,
  IntegrationHostInput,
  IntegrationResources,
} from "../../../integration-sdk";
import { integrationHostInput } from "../../integrations/input-context";
import { projectInvestigationSystemPrompt } from "../subagent-system-prompt";
import { cakeAgentDocumentationDirectory } from "./cake-agent-documentation";
import { materializeBuiltinSkills } from "./builtin-skills";
import { detectGitWorktree, worktreeSystemPrompt } from "./worktree-system-prompt";
import { renderPromptTemplate } from "./prompt-template";
import projectPromptTemplate from "./prompts/project.md?raw";
import { cakeLinkForms } from "../../../contracts/conversations/cake-link";
import commonPromptTemplate from "./prompts/common.md?raw";
import browserPrompt from "./prompts/browser.md?raw";
import type { BrowserControl } from "../../../contracts/browser/browser-agent-control";

export interface AgentResourceOptions {
  cwd: string;
  agentDir: string;
  additionalSystemPrompt?: string;
  isolatedSystemPrompt?: string;
  reportOnly?: boolean;
  auxiliary?: boolean;
  worktreeLanding?: "merge" | "pull-request";
  projectInvestigation?: boolean;
  allowMutations?: boolean;
  /** Present only for agents that have the browser commands. */
  browserControl?: BrowserControl;
}

export const section = (name: string, text?: string) =>
  text ? `<${name}>\n${text}\n</${name}>` : "";

/**
 * What the agent can reach. `local`: it shares Cake's filesystem, so host paths (skills,
 * worktree) are usable. `cakeTools`: it can call Cake-hosted tools, so Cake workflow
 * instructions and the Cake documentation path apply.
 */
export interface AgentResourceAccess {
  readonly local?: boolean;
  readonly cakeTools?: boolean;
}

/** Shared Cake prompt fragments. Native loaders can append these without repeating discovery. */
export async function prepareAgentResources(
  options: AgentResourceOptions,
  { local = true, cakeTools = true }: AgentResourceAccess = {},
) {
  if (options.reportOnly || options.isolatedSystemPrompt !== undefined)
    return { sections: [], skillDirectory: undefined };
  const [docs, worktree, skillDirectory] = await Promise.all([
    options.projectInvestigation || !cakeTools
      ? undefined
      : cakeAgentDocumentationDirectory(options.agentDir),
    local ? detectGitWorktree(options.cwd) : undefined,
    local && (!options.auxiliary || options.projectInvestigation)
      ? materializeBuiltinSkills(options.agentDir)
      : undefined,
  ]);
  const sections = [
    section(
      "cake_system_prompt",
      docs &&
        [
          renderPromptTemplate(projectPromptTemplate, {
            commonPrompt: renderPromptTemplate(commonPromptTemplate, {
              cakeLinkForms,
              settingsFilePolicy: "Never edit settings files.",
            }),
            cakeDocsDirectory: docs,
          }),
          ...(options.browserControl ? [browserPrompt.trim()] : []),
        ].join("\n\n"),
    ),
    section("session_instructions", options.additionalSystemPrompt),
    section(
      "worktree_instructions",
      worktree &&
        worktreeSystemPrompt(
          worktree,
          cakeTools ? (options.worktreeLanding ?? "merge") : undefined,
        ),
    ),
    section(
      "project_investigation",
      options.projectInvestigation
        ? projectInvestigationSystemPrompt({
            allowMutations: options.allowMutations ?? false,
            cakeTools,
          })
        : undefined,
    ),
  ].filter(Boolean);
  return { sections, skillDirectory };
}

/** What Cake tools need from the open session that calls them. */
export interface AgentHostSession {
  /** Whether the session's current model can look at an image. */
  readonly acceptsImages: Effect.Effect<boolean, SessionRuntimeError>;
  /** Turns running right now. A tool call belongs to the ones running when it began. */
  readonly runningTurns: () => readonly string[];
}

/** Keep native registration hooks private. The public host carries only the granted tools. */
export interface AgentHostAccess {
  readonly connect?: (session: AgentHostSession) => void;
  /** Ends every running tool call, including an open question. */
  readonly interruptCalls?: () => void;
  /** Ends only questions, for calls whose turns have all ended. Other work runs on. */
  readonly closeQuestions?: (ended: (turnIds: readonly string[]) => boolean) => void;
  /** The agent's context lost the results of its earlier calls. */
  readonly forgetResults?: () => void;
  /** Whether the agent's Cake tool has this command. */
  readonly offers?: (command: string) => boolean;
  readonly fragments: () => ReturnType<typeof prepareAgentResources>;
  readonly operations?: ProjectCakeOperations;
  readonly coordinator?: CoordinatorCakeOperations;
  readonly configure: (selection: ChatConfiguration) => void;
}

export class PreparedAgentHost implements IntegrationHost {
  readonly #access: AgentHostAccess;
  readonly #tools: () => NonNullable<IntegrationHost["tools"]>;
  readonly workspace?: NonNullable<IntegrationHost["workspace"]>;
  readonly commandSkills?: NonNullable<IntegrationHost["commandSkills"]>;
  readonly input: IntegrationHostInput = integrationHostInput;

  constructor(
    access: AgentHostAccess,
    tools: () => NonNullable<IntegrationHost["tools"]>,
    readonly resources: IntegrationHost["resources"],
    workspace?: IntegrationHost["workspace"],
    commandSkills?: IntegrationHost["commandSkills"],
  ) {
    this.#access = access;
    this.#tools = tools;
    if (commandSkills) this.commandSkills = commandSkills;
    if (workspace) this.workspace = workspace;
  }

  get tools() {
    return this.#tools();
  }

  static access(host: IntegrationHost | undefined) {
    return host instanceof PreparedAgentHost ? host.#access : undefined;
  }
}

export const refreshIntegrationHost = Effect.fn("IntegrationHost.refresh")(
  (host: IntegrationHost, selection: ChatConfiguration) =>
    Effect.sync(() => PreparedAgentHost.access(host)?.configure(selection)),
);

export const connectIntegrationHost = (host: IntegrationHost, session: AgentHostSession) =>
  PreparedAgentHost.access(host)?.connect?.(session);
export const interruptIntegrationCalls = (host: IntegrationHost) =>
  PreparedAgentHost.access(host)?.interruptCalls?.();
export const closeIntegrationQuestions = (
  host: IntegrationHost,
  ended: (turnIds: readonly string[]) => boolean,
) => PreparedAgentHost.access(host)?.closeQuestions?.(ended);

export const forgetIntegrationResults = (host: IntegrationHost) =>
  PreparedAgentHost.access(host)?.forgetResults?.();

/** Whether the agent has Cake's subagents. */
export const hasSubagents = (host: IntegrationHost) =>
  PreparedAgentHost.access(host)?.offers?.("subagents.start") === true;

const missing = (error: unknown) =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

export async function projectContext(cwd: string) {
  try {
    return section("project_context", await readFile(join(cwd, "AGENTS.md"), "utf8"));
  } catch (error) {
    if (missing(error)) return "";
    throw error;
  }
}

/** Expose portable skill metadata, never extension code or provider-owned configuration. */
export async function skillIndex(
  directory: string,
  builtin: boolean,
): Promise<NonNullable<IntegrationResources["skills"]>> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (missing(error)) return [];
    throw error;
  });
  const skills = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name, "SKILL.md");
    const source = await readFile(path, "utf8").catch((error) => {
      if (missing(error)) return "";
      throw error;
    });
    const metadata = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source)?.[1];
    if (!metadata || /^disable-model-invocation:\s*true\s*$/m.test(metadata)) continue;
    const name = /^name:[ \t]*([a-z0-9-]+)[ \t]*$/m.exec(metadata)?.[1];
    const description = /^description:[ \t]*(.+)$/m.exec(metadata)?.[1]?.trim();
    if (name && description && name === entry.name)
      skills.push({
        name: builtin ? `cake:${name}` : name,
        description: description.slice(0, 8192),
        path,
      });
  }
  return skills;
}

/** The skills that belong to this folder. */
export const folderSkills = (cwd: string) => skillIndex(join(cwd, ".agents", "skills"), false);
