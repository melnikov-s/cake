import { observeSdkSpawn, type AgentProcess } from "../../../diagnostics/agent-process";
import { access } from "node:fs/promises";
import type {
  Options as ClaudeOptions,
  Query,
  SdkPluginConfig,
  SDKControlInitializeResponse,
  SDKUserMessage,
  Settings,
} from "@anthropic-ai/claude-agent-sdk";
import { Option, Schema } from "effect";
import { jsonValueSchema, type JsonValue } from "../../../../contracts/serialization/json-contract";
import type {
  IntegrationCatalog,
  IntegrationCommand,
  IntegrationOption,
  IntegrationUsage,
  ModelSelection,
  PlanLimit,
} from "../../../../integration-sdk";
import { readTranscript } from "./native";
import { planLimits, usageUnavailable } from "./plan-usage";
import {
  accountLabel,
  billedToPlan,
  claudeEnvironment,
  ClaudeUnavailable,
  findClaude,
  homeDirectory,
  isSignedOut,
  signedOut,
} from "./program";
import { withoutPluginName } from "./skill-plugins";
import { sessionNotes } from "./store";

export const provider = "claude";
const defaultModel = "default";
const checkedFor = 5 * 60_000;
const startupTimeout = 60_000;
const countTimeout = 60_000;
const usageTimeout = 30_000;
/** How long the MCP servers of a session that is only looked at get to connect. */
const serversTimeout = 5_000;
/** A company can manage MCP servers here. Claude Code then refuses to ignore other servers. */
const managedServers = "/Library/Application Support/ClaudeCode/managed-mcp.json";

/** The model and effort that Claude Code really uses, after its own settings and limits. */
const InUse = Schema.Struct({
  model: Schema.optional(Schema.NullOr(Schema.String)),
  effort: Schema.optional(Schema.NullOr(Schema.String)),
});
export interface InUse extends Schema.Schema.Type<typeof InUse> {}
const decodeInUse = Schema.decodeUnknownOption(Schema.Struct({ applied: InUse }));
const answerTimeout = 2_000;

/**
 * Asks a running Claude Code what it uses. The SDK's types leave the request out, so a program
 * that does not know it is fine. The rest of the answer is all of the user's settings, which can
 * hold credentials: nothing but these two fields may leave this function.
 */
export async function inUse(running: Query): Promise<InUse> {
  const asking: Query & { getSettings?(): Promise<Schema.Json> } = running;
  const answer = await within(
    answerTimeout,
    asking.getSettings?.().catch(() => undefined) ?? Promise.resolve(undefined),
  );
  return Option.match(decodeInUse(answer), {
    onNone: () => ({}),
    onSome: ({ applied }) => applied,
  });
}

/** How full the context is, by Claude Code's own estimate. This asks no model and no API. */
export const contextIn = (running: Query): Promise<IntegrationUsage["context"]> =>
  running.getContextUsage({ detail: "summary" }).then(
    ({ totalTokens, rawMaxTokens, maxTokens, percentage }) => ({
      tokens: totalTokens,
      contextWindow: rawMaxTokens || maxTokens,
      percent: percentage,
    }),
    () => undefined,
  );

/**
 * Leaves out the skills that come with Claude Code or from claude.ai. Those of the user, the
 * project and installed plugins stay, and so do the user's own choices for each of them.
 */
const ownSkillsOnly: Settings = {
  disableBundledSkills: true,
  syncClaudeAiSkills: false,
  // Its one skill counts as a plugin's, so the first setting misses it.
  enabledPlugins: { "plugin-authoring@builtin": false },
};

/** Each source with its own size. Claude Code asks Anthropic's API to count, which runs no model. */
export async function detailedContext(running: Query, signal: AbortSignal): Promise<JsonValue> {
  signal.throwIfAborted();
  const answer = await within(countTimeout, running.getContextUsage({ detail: "full" }));
  if (!answer) throw new Error("Claude Code took too long to count its context. Try again.");
  return Schema.decodeUnknownSync(jsonValueSchema)(answer);
}

/** What Claude Code reports about itself when it starts. */
interface Report extends Pick<SDKControlInitializeResponse, "account" | "commands" | "models"> {
  readonly inUse?: InUse;
}

/** Cake keeps one Claude session per chat, so commands that replace the session are left out. */
const replacesSession = /^\/?(?:clear|new|reset|resume|exit|quit|login|logout)(?:\s|$)/;
export function refuseCommand(text: string) {
  const command = replacesSession.exec(text.startsWith("/") ? text : "")?.[0].trim();
  if (command)
    throw new Error(`${command} doesn’t work here. Start another session in Cake instead.`);
}
/** Claude Code's own commands for its subagents and for sessions that its servers start. */
const withoutUse = new Set(["agents", "list-agents", "__remote-workflow", "workflow-launch-exec"]);
export const slashCommands = ({ commands }: Pick<Report, "commands">): IntegrationCommand[] =>
  commands.flatMap(({ name, description, argumentHint, builtin }) =>
    replacesSession.test(name) || (builtin && withoutUse.has(name))
      ? []
      : [
          {
            name,
            ...(description ? { description: withoutPluginName(name, description) } : null),
            ...(argumentHint ? { argumentHint } : null),
            kind: builtin ? "command" : "skill",
          },
        ],
  );

const effortLevels = ["low", "medium", "high", "xhigh", "max"] as const;
/** The user's choices, in Claude Code's terms. Anything unset follows their Claude settings. */
interface ClaudeSelection {
  readonly model?: string;
  readonly effort?: (typeof effortLevels)[number];
}
export function claudeSelection(selection: ModelSelection | undefined): ClaudeSelection {
  const { modelId, options } = selection ?? {};
  const effort = effortLevels.find((level) => level === options?.effort);
  return {
    ...(modelId && modelId !== defaultModel ? { model: modelId } : null),
    ...(effort ? { effort } : null),
  };
}

export async function within<A>(milliseconds: number, work: Promise<A>): Promise<A | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), milliseconds);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** Leaves Claude the tools that Cake passes to it, and nothing that the user or project adds. */
export async function withoutOwnTools(
  managed = managedServers,
): Promise<Pick<ClaudeOptions, "tools" | "skills" | "managedSettings" | "strictMcpConfig">> {
  const hasManaged = await access(managed).then(
    () => true,
    () => false,
  );
  if (hasManaged)
    throw new Error(
      "This Mac’s administrator adds MCP servers to every Claude Code session, so Cake can’t limit Claude to its own tools here. Choose a model of another integration.",
    );
  return {
    tools: [],
    skills: [],
    strictMcpConfig: true,
    managedSettings: { disableAllHooks: true },
  };
}

export const notOffered = (modelId: string) =>
  new Error(`Claude Code doesn’t offer ${modelId}. Choose another model.`);

/** The user's installed Claude Code, shared by every session. */
export class ClaudeCode {
  readonly #reports = new Map<string, { readonly at: number; readonly report: Promise<Report> }>();
  #latest: Report | undefined;
  /** The last list of models from outside any project, however old. */
  #listed: Report | undefined;

  constructor(readonly env: NodeJS.ProcessEnv) {}

  /** Loaded on first use, so that turning Claude on or starting Cake stays quick. */
  sdk() {
    return import("@anthropic-ai/claude-agent-sdk");
  }

  /**
   * Every start of Claude Code goes through here, so none can use another program or an API key.
   * `settings` apply once it runs, on top of all others. They must not be start options: a
   * company's launcher can pass its own then, such as a proxy and models, and Claude Code either
   * refuses both or the launcher drops its own. `options.env` is added to the environment.
   */
  async start(
    prompt: AsyncIterable<SDKUserMessage>,
    options: Omit<ClaudeOptions, "settings" | "settingsDelivery">,
    settings?: Settings,
    observer?: AgentProcess,
  ) {
    const path = await findClaude(this.env);
    const { query } = await this.sdk();
    let errors = "";
    const running = observeSdkSpawn(observer, path, () =>
      query({
        prompt,
        options: {
          ...options,
          pathToClaudeCodeExecutable: path,
          env: { ...claudeEnvironment(this.env), ...options.env },
          stderr: (text) => {
            errors = `${errors}${text}`.slice(-2_000);
          },
        },
      }),
    );
    const ready = async () => {
      const report = await running.initializationResult();
      if (isSignedOut(report.account)) throw signedOut(this.env);
      await running.applyFlagSettings({ ...ownSkillsOnly, ...settings });
      // It read its skills before it had these settings.
      await running.reloadSkills();
      return { ...report, commands: await running.supportedCommands() };
    };
    try {
      const report = await within(startupTimeout, ready());
      if (!report) throw new ClaudeUnavailable("Claude Code took too long to start. Try again.");
      this.#latest = report;
      return { query: running, report };
    } catch (error) {
      observer?.stopping("startup");
      running.close();
      if (error instanceof ClaudeUnavailable) throw error;
      const reason = errors.trim().split("\n").at(-1) || (error instanceof Error && error.message);
      throw new ClaudeUnavailable(
        `Claude Code could not start.${reason ? ` It said: ${reason}` : ""}`,
      );
    }
  }

  /** Starts Claude Code just long enough to ask it something. Saves nothing. */
  async #briefly<A>(
    options: Omit<ClaudeOptions, "settings" | "settingsDelivery">,
    ask: (running: Awaited<ReturnType<ClaudeCode["start"]>>) => Promise<A>,
    prompt = silence,
  ): Promise<A> {
    const done = new AbortController();
    const managed = await access(managedServers).then(
      () => true,
      () => false,
    );
    const running = await this.start(prompt(done.signal), {
      cwd: homeDirectory(this.env),
      ...options,
      persistSession: false,
      // The user's hooks are for real sessions. A company's own policy can overrule this.
      managedSettings: { disableAllHooks: true },
      ...(managed ? null : { strictMcpConfig: true }),
    });
    try {
      return await ask(running);
    } finally {
      done.abort();
      running.query.close();
    }
  }

  /** Sends no message. */
  #ask(
    workingDirectory: string | undefined,
    selection: ModelSelection | undefined,
    plugins: SdkPluginConfig[],
  ): Promise<Report> {
    return this.#briefly(
      {
        ...(workingDirectory ? { cwd: workingDirectory } : null),
        ...claudeSelection(selection),
        plugins,
      },
      async ({ query, report }) => ({ ...report, inUse: await inUse(query) }),
    );
  }

  /**
   * The limits of the user's plan, or `undefined` when they pay another way. Claude Code answers
   * `/usage` by itself, without a model. Only the structured report counts, never the text.
   */
  planUsage(signal?: AbortSignal): Promise<readonly PlanLimit[] | undefined> {
    const send = Promise.withResolvers<void>();
    return this.#briefly(
      {},
      async ({ query, report }) => {
        signal?.throwIfAborted();
        if (!billedToPlan(report.account)) return undefined;
        // Anything else by this name, such as a skill of the user's, would go to a model.
        if (!report.commands.some(({ name, builtin }) => name === "usage" && builtin))
          throw usageUnavailable();
        const close = () => query.close();
        signal?.addEventListener("abort", close, { once: true });
        try {
          send.resolve();
          const usage = await within(usageTimeout, usageReport(query));
          signal?.throwIfAborted();
          return planLimits(usage);
        } finally {
          signal?.removeEventListener("abort", close);
        }
      },
      async function* (ended) {
        await send.promise;
        yield {
          type: "user",
          message: { role: "user", content: "/usage" },
          parent_tool_use_id: null,
        };
        yield* silence(ended);
      },
    );
  }

  /**
   * Continues a session just long enough to count its context. It is sent nothing, runs none of
   * the user's hooks and saves nothing, so the session stays as it was.
   */
  async peek(
    options: Omit<ClaudeOptions, "settings">,
    settings: Settings,
    signal: AbortSignal,
  ): Promise<JsonValue> {
    signal.throwIfAborted();
    const done = new AbortController();
    const { query } = await this.start(
      silence(done.signal),
      { ...options, persistSession: false, managedSettings: { disableAllHooks: true } },
      settings,
    );
    const end = () => {
      done.abort();
      query.close();
    };
    signal.addEventListener("abort", end, { once: true });
    try {
      signal.throwIfAborted();
      const until = Date.now() + serversTimeout;
      while (
        Date.now() < until &&
        (await query.mcpServerStatus()).some(({ status }) => status === "pending")
      )
        await new Promise((resolve) => setTimeout(resolve, 100));
      return await detailedContext(query, signal);
    } finally {
      signal.removeEventListener("abort", end);
      end();
    }
  }

  /** Remembered for a few minutes. A failure is not, so signing in takes effect at once. */
  report(
    workingDirectory?: string,
    {
      refresh = false,
      selection,
      plugins = [],
    }: { refresh?: boolean; selection?: ModelSelection; plugins?: SdkPluginConfig[] } = {},
  ): Promise<Report> {
    const key = JSON.stringify([workingDirectory, claudeSelection(selection), plugins]);
    const known = this.#reports.get(key);
    if (known && !refresh && Date.now() - known.at < checkedFor) return known.report;
    const report = this.#ask(workingDirectory, selection, plugins);
    this.#reports.set(key, { at: Date.now(), report });
    report.catch(() => {
      if (this.#reports.get(key)?.report === report) this.#reports.delete(key);
    });
    return report;
  }

  /** Asks Claude Code, unless it was asked lately or, with `cached`, ever. */
  async #list({ refresh, cached }: { refresh?: boolean; cached?: boolean } = {}) {
    if (cached && this.#listed) return this.#listed;
    this.#listed = await this.report(undefined, { refresh: refresh === true });
    return this.#listed;
  }

  /**
   * A new session can start on an old list, and Claude Code accepts any name. What it reports once
   * it runs shows whether the model is still there. A project can hide models that others have.
   */
  async requireModel(modelId: string | undefined, { models }: Pick<Report, "models">) {
    const listed = ({ value }: Report["models"][number]) => value === modelId;
    if (!modelId || modelId === defaultModel || models.some(listed)) return;
    const all = await this.#list().catch(() => undefined);
    if (all && !all.models.some(listed)) throw notOffered(modelId);
  }

  async catalog(request?: { refresh?: boolean; cached?: boolean }): Promise<IntegrationCatalog> {
    // Notice a removed or replaced program even while the last report is still fresh.
    await findClaude(this.env);
    const { account, models } = await this.#list(request);
    const label = accountLabel(account);
    const [first] = models;
    const modelId = models.some(({ value }) => value === defaultModel)
      ? defaultModel
      : first?.value;
    return {
      providers: [
        {
          id: provider,
          name: "Claude",
          authenticated: true,
          ...(label ? { authLabel: label } : null),
        },
      ],
      models: models.map(({ value, displayName, supportsEffort, supportedEffortLevels }) => ({
        provider,
        id: value,
        name: displayName,
        reasoning: supportsEffort ?? false,
        input: ["text", "image"],
        ...(supportedEffortLevels?.length
          ? { options: [effortOption(supportedEffortLevels)] }
          : null),
      })),
      ...(modelId ? { defaults: { provider, modelId } } : null),
    };
  }

  /** The session that has a message: this one, or one it continues without tool activity. */
  async #holding(sessionId: string, messageId: string, dataDir: string | undefined) {
    let current: string | undefined = sessionId;
    while (current) {
      if ((await readTranscript(this.env, current))?.hasInput(messageId)) return current;
      current = (await sessionNotes(dataDir, current).read()).prunedFrom?.sessionId;
    }
    return sessionId;
  }

  /**
   * Copies a conversation up to a message. Claude Code finds a session by ID from any directory,
   * so the copy can also continue in a new worktree.
   */
  async fork(sessionId: string, messageId: string, title: string, dataDir: string | undefined) {
    const { forkSession } = await this.sdk();
    const source = await this.#holding(sessionId, messageId, dataDir);
    const { sessionId: nativeRef } = await forkSession(source, {
      upToMessageId: messageId,
      title,
    });
    const { instructions, givenAgain } = await sessionNotes(dataDir, source).read();
    if (instructions || givenAgain)
      await sessionNotes(dataDir, nativeRef).write({
        ...(instructions ? { instructions } : null),
        ...(givenAgain ? { givenAgain } : null),
      });
    return { nativeRef };
  }

  /** What to call the model of a session. `used` is what Claude Code reports, which tells what
   * its default stands for. */
  modelName(modelId = defaultModel, used?: string | null) {
    const models = this.#latest?.models ?? [];
    const named = (id: string) => models.find(({ value }) => value === id)?.displayName;
    if (modelId !== defaultModel || !used) return named(modelId);
    const known = models.find(
      ({ value, resolvedModel }) => value !== defaultModel && resolvedModel === used,
    );
    return `Default (${known?.displayName ?? named(used) ?? used})`;
  }

  /** Whether a model has an effort setting. `undefined` until Claude Code has listed it. */
  hasEffort(modelId = defaultModel) {
    const model = this.#latest?.models.find(({ value }) => value === modelId);
    return model && model.supportsEffort === true;
  }
}

const effortOption = (choices: readonly string[]): IntegrationOption => ({
  id: "effort",
  label: "Effort",
  type: "select",
  choices,
});

async function usageReport(running: Query) {
  for await (const message of running) {
    if (message.type === "assistant" && message.usage_report) return message.usage_report;
    if (message.type === "result") return undefined;
  }
  return undefined;
}

/** A prompt that never comes. Claude Code starts, reports, and waits. */
const silence = (signal: AbortSignal): AsyncIterable<SDKUserMessage> => ({
  [Symbol.asyncIterator]: () => ({
    next: () =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve({ done: true, value: undefined }), {
          once: true,
        });
      }),
  }),
});
