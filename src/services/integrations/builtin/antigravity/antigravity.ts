import type { AgentProcess } from "../../../diagnostics/agent-process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import type {
  IntegrationCatalog,
  IntegrationCommand,
  IntegrationOption,
  LimitShell,
  ModelSelection,
} from "../../../../integration-sdk";
import {
  AcpProcess,
  configOptionId,
  isAuthRequiredError,
  selectChoicesOf,
  type AcpAvailableCommand,
  type AcpClientHandlers,
  type AcpConfigOption,
  type AcpInitializeResult,
  type AcpMcpHttpServer,
  type AcpSessionSetupResult,
} from "./acp";
import {
  accountLabel,
  AntigravityUnavailable,
  appDataDirectory,
  compareVersions,
  findAntigravity,
  limitedEnvironment,
  minimumVersion,
  parseVersion,
  readAccountEmail,
  signedOut,
  supportsEagerMcp,
} from "./program";

export const provider = "antigravity";
export const defaultModel = "default";
const checkedFor = 5 * 60_000;
const startupTimeout = 60_000;
const commandWaitMs = 250;

/** Cake keeps one Antigravity session per chat, so commands that replace it are left out. */
const replacesSession = /^\/?(?:clear|new|reset|resume|exit|quit|login|logout)(?:\s|$)/;
export function refuseCommand(text: string) {
  const command = replacesSession.exec(text.startsWith("/") ? text : "")?.[0].trim();
  if (command)
    throw new Error(`${command} doesn’t work here. Start another session in Cake instead.`);
}

export function slashCommands(commands: readonly AcpAvailableCommand[]): IntegrationCommand[] {
  const seen = new Set<string>();
  return commands.flatMap(({ name, description, input }) => {
    const trimmed = name.trim();
    if (!trimmed || seen.has(trimmed) || replacesSession.test(trimmed)) return [];
    seen.add(trimmed);
    const hint = input?.hint?.trim();
    const detail = description?.trim();
    return [
      {
        name: trimmed,
        ...(detail ? { description: detail } : null),
        ...(hint ? { argumentHint: hint } : null),
        kind: "command",
      },
    ];
  });
}

export interface AntigravitySelection {
  readonly model?: string;
  readonly effort?: string;
}

export function antigravitySelection(selection: ModelSelection | undefined): AntigravitySelection {
  const { modelId, options } = selection ?? {};
  const rawEffort = options?.effort;
  const effort =
    Schema.is(Schema.String)(rawEffort) && rawEffort.trim() ? rawEffort.trim() : undefined;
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

export function findConfigOption(
  options: readonly AcpConfigOption[] | null | undefined,
  categoryOrId: "model" | "thought_level" | "mode",
): AcpConfigOption | undefined {
  return options?.find(
    (option) =>
      option.category === categoryOrId ||
      configOptionId(option) === categoryOrId ||
      (categoryOrId === "thought_level" && option.category === "thinking"),
  );
}

export function currentSelectValue(option: AcpConfigOption | undefined): string | undefined {
  return option && Schema.is(Schema.String)(option.currentValue) && option.currentValue.trim()
    ? option.currentValue.trim()
    : undefined;
}

export interface ThinkingChoices {
  readonly choices: readonly string[];
  readonly current?: string;
}

export function thinkingChoices(
  options: readonly AcpConfigOption[] | null | undefined,
): ThinkingChoices {
  const option = findConfigOption(options, "thought_level");
  if (!option || option.type !== "select") return { choices: [] };
  const choices = selectChoicesOf(option)
    .map(({ value }) => value.trim())
    .filter(Boolean);
  const current = currentSelectValue(option);
  return { choices, ...(current ? { current } : null) };
}

interface DiscoveredModel {
  readonly id: string;
  readonly name: string;
  readonly effortChoices: readonly string[];
  readonly defaultEffort?: string;
}

export interface Report {
  readonly version: string;
  readonly tierName?: string;
  readonly email?: string;
  readonly supportsImage: boolean;
  readonly defaultModelId?: string;
  readonly defaultEffort?: string;
  readonly models: readonly DiscoveredModel[];
  readonly commands: readonly AcpAvailableCommand[];
}

export function supportsSystemPromptAppend(initialize: AcpInitializeResult): boolean {
  return initialize.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true;
}

function buildSessionMeta(
  initialize: AcpInitializeResult,
  instructions?: string,
  eagerMcpServers: readonly string[] = [],
): Schema.Json | undefined {
  const antigravity: Record<string, Schema.Json> = {};
  if (instructions && supportsSystemPromptAppend(initialize))
    antigravity.systemPrompt = { append: instructions };
  if (eagerMcpServers.length && supportsEagerMcp(initialize.agentInfo?.version))
    antigravity.eagerMcpServers = [...eagerMcpServers];
  return Object.keys(antigravity).length ? { antigravity } : undefined;
}

function selectAuthMethod(initialize: AcpInitializeResult): string {
  const methods = initialize.authMethods ?? [];
  if (methods.some(({ id }) => id === "oauth-personal")) return "oauth-personal";
  return methods[0]?.id ?? "oauth-personal";
}

function modelEntriesFromSetup(setup: AcpSessionSetupResult): readonly {
  readonly id: string;
  readonly name: string;
}[] {
  const config = findConfigOption(setup.configOptions, "model");
  const raw =
    config && config.type === "select"
      ? selectChoicesOf(config).map(({ value, name }) => ({ id: value, name }))
      : (setup.models?.availableModels.map(({ modelId, name }) => ({ id: modelId, name })) ?? []);
  const seen = new Set<string>();
  const names = new Set<string>();
  return raw.flatMap(({ id, name }) => {
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) return [];
    seen.add(trimmed);
    const base = name.trim() || trimmed;
    const label = names.has(base) ? `${base} (${trimmed})` : base;
    names.add(base);
    return [{ id: trimmed, name: label }];
  });
}

function initialModelId(setup: AcpSessionSetupResult): string | undefined {
  const config = findConfigOption(setup.configOptions, "model");
  return currentSelectValue(config) ?? setup.models?.currentModelId?.trim() ?? undefined;
}

const effortOption = (choices: readonly string[]): IntegrationOption => ({
  id: "effort",
  label: "Effort",
  type: "select",
  choices,
});

/** The user's installed Antigravity CLI, shared by every session. */
export class AntigravityCli {
  readonly #reports = new Map<string, { readonly at: number; readonly report: Promise<Report> }>();
  #latest: Report | undefined;

  constructor(readonly env: NodeJS.ProcessEnv) {}

  /** Starts `agy acp`, verifies version and sign-in, and returns the live connection. */
  async connect(
    cwd: string,
    handlers: AcpClientHandlers = {},
    limitShell?: LimitShell,
    observer?: AgentProcess,
  ): Promise<{
    readonly process: AcpProcess;
    readonly initialize: AcpInitializeResult;
    readonly tierName?: string;
    readonly version: string;
  }> {
    const found = await findAntigravity(this.env);
    const env = limitShell ? await limitedEnvironment(this.env, limitShell) : this.env;
    const proc = new AcpProcess(found.path, ["acp"], { cwd, env }, handlers, observer);
    const ready = async () => {
      const initialize = await proc.initialize();
      const handshakeVersion = initialize.agentInfo?.version;
      const parsed = parseVersion(handshakeVersion);
      const minParsed = parseVersion(minimumVersion);
      if (parsed && minParsed && compareVersions(parsed, minParsed) < 0)
        throw new AntigravityUnavailable(
          `Antigravity CLI ${handshakeVersion} is too old. Cake needs ${minimumVersion} or later. Run agy update in Terminal, then try again.`,
        );
      const auth = await proc.authenticate(selectAuthMethod(initialize));
      return {
        initialize,
        tierName: auth._meta?.antigravity?.tier?.name,
        version: handshakeVersion ?? found.version,
      };
    };
    try {
      const result = await within(startupTimeout, ready());
      if (!result)
        throw new AntigravityUnavailable("Antigravity CLI took too long to start. Try again.");
      return { process: proc, ...result };
    } catch (error) {
      await proc.close();
      if (error instanceof AntigravityUnavailable) throw error;
      if (isAuthRequiredError(error)) throw signedOut(this.env);
      const reason =
        proc.stderrTail.split("\n").at(-1) || (error instanceof Error ? error.message : "");
      throw new AntigravityUnavailable(
        `Antigravity CLI could not start.${reason ? ` It said: ${reason}` : ""}`,
      );
    }
  }

  /** Opens a disposable session just long enough to read models, effort levels and commands. */
  async #probe(workingDirectory: string | undefined): Promise<Report> {
    const tempDir = workingDirectory ? undefined : await mkdtemp(join(tmpdir(), "cake-agy-probe-"));
    const cwd = workingDirectory ?? tempDir ?? tmpdir();
    let commands: readonly AcpAvailableCommand[] = [];
    let commandsArrived: (() => void) | undefined;
    const waitCommands = new Promise<void>((resolve) => {
      commandsArrived = resolve;
    });
    const {
      process: proc,
      initialize,
      tierName,
      version,
    } = await this.connect(cwd, {
      onSessionUpdate: ({ update }) => {
        if (update.sessionUpdate === "available_commands_update" && update.availableCommands) {
          commands = update.availableCommands;
          commandsArrived?.();
        }
      },
    });
    let sessionId: string | undefined;
    try {
      const setup = await within(startupTimeout, proc.newSession({ cwd, mcpServers: [] }));
      if (!setup)
        throw new AntigravityUnavailable("Antigravity CLI took too long to open a session.");
      sessionId = setup.sessionId;
      const defaultModelId = initialModelId(setup);
      const initialThinking = thinkingChoices(setup.configOptions);
      const listed = modelEntriesFromSetup(setup);
      const effortByModel = new Map<
        string,
        { readonly choices: readonly string[]; readonly current?: string }
      >();
      if (defaultModelId) effortByModel.set(defaultModelId, initialThinking);
      // Thinking levels differ per model and are reported only when each model is selected.
      if (sessionId && findConfigOption(setup.configOptions, "model")) {
        for (const entry of listed) {
          if (entry.id === defaultModelId) continue;
          const updated = await proc
            .setConfigOption(sessionId, "model", entry.id)
            .catch(() => undefined);
          if (updated) effortByModel.set(entry.id, thinkingChoices(updated));
        }
        if (defaultModelId)
          await proc.setConfigOption(sessionId, "model", defaultModelId).catch(() => undefined);
      }
      await within(commandWaitMs, waitCommands);
      const email = await readAccountEmail(this.env);
      const models: DiscoveredModel[] = listed.map(({ id, name }) => {
        const effort = effortByModel.get(id);
        return {
          id,
          name,
          effortChoices: effort?.choices ?? [],
          ...(effort?.current ? { defaultEffort: effort.current } : null),
        };
      });
      const report: Report = {
        version,
        ...((tierName ?? setup._meta?.antigravity?.tier?.name)
          ? { tierName: tierName ?? setup._meta?.antigravity?.tier?.name }
          : null),
        ...(email ? { email } : null),
        supportsImage: initialize.agentCapabilities?.promptCapabilities?.image !== false,
        ...(defaultModelId ? { defaultModelId } : null),
        ...(initialThinking.current ? { defaultEffort: initialThinking.current } : null),
        models,
        commands,
      };
      this.#latest = report;
      return report;
    } catch (error) {
      if (error instanceof AntigravityUnavailable) throw error;
      if (isAuthRequiredError(error)) throw signedOut(this.env);
      throw new AntigravityUnavailable(
        `Antigravity CLI could not list models.${error instanceof Error && error.message ? ` It said: ${error.message}` : ""}`,
      );
    } finally {
      if (sessionId) {
        await proc.deleteSession(sessionId);
        await proc.closeSession(sessionId);
      }
      await proc.close();
      if (sessionId) await this.#removeDisposableFiles(sessionId);
      if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async #removeDisposableFiles(sessionId: string) {
    if (!/^[\w-]+$/.test(sessionId)) return;
    const data = appDataDirectory(this.env);
    await Promise.all([
      rm(join(data, "conversations", `${sessionId}.db`), { force: true }).catch(() => undefined),
      rm(join(data, "conversations", `${sessionId}.db-wal`), { force: true }).catch(
        () => undefined,
      ),
      rm(join(data, "conversations", `${sessionId}.db-shm`), { force: true }).catch(
        () => undefined,
      ),
      rm(join(data, "brain", sessionId), { recursive: true, force: true }).catch(() => undefined),
    ]);
  }

  /** Remembered for a few minutes. A failure is not, so signing in takes effect at once. */
  report(
    workingDirectory?: string,
    { refresh = false }: { refresh?: boolean } = {},
  ): Promise<Report> {
    const key = workingDirectory ?? "";
    const known = this.#reports.get(key);
    if (known && !refresh && Date.now() - known.at < checkedFor) return known.report;
    const report = this.#probe(workingDirectory);
    this.#reports.set(key, { at: Date.now(), report });
    report.catch(() => {
      if (this.#reports.get(key)?.report === report) this.#reports.delete(key);
    });
    return report;
  }

  async catalog(refresh = false): Promise<IntegrationCatalog> {
    // Notice a removed or replaced program even while the last report is still fresh.
    await findAntigravity(this.env);
    const report = await this.report(undefined, { refresh });
    const label = accountLabel(report.tierName, report.email);
    const input = report.supportsImage ? (["text", "image"] as const) : (["text"] as const);
    const defaultEntry = report.models.find(({ id }) => id === report.defaultModelId);
    const defaultChoices = defaultEntry?.effortChoices ?? [];
    const models = [
      ...(report.models.length
        ? [
            {
              provider,
              id: defaultModel,
              name: defaultEntry ? `Default (${defaultEntry.name})` : "Default",
              reasoning: defaultChoices.length > 0,
              input,
              ...(defaultChoices.length ? { options: [effortOption(defaultChoices)] } : null),
            },
          ]
        : []),
      ...report.models.map(({ id, name, effortChoices }) => ({
        provider,
        id,
        name,
        reasoning: effortChoices.length > 0,
        input,
        ...(effortChoices.length ? { options: [effortOption(effortChoices)] } : null),
      })),
    ];
    return {
      providers: [
        {
          id: provider,
          name: "Antigravity",
          authenticated: true,
          ...(label ? { authLabel: label } : null),
        },
      ],
      models,
      ...(models.length ? { defaults: { provider, modelId: defaultModel } } : null),
    };
  }

  /** Opens or resumes an ACP session for a live Cake conversation. */
  async openSession(params: {
    readonly observer?: AgentProcess;
    readonly cwd: string;
    readonly resumeSessionId?: string;
    readonly mcpServers: readonly AcpMcpHttpServer[];
    readonly instructions?: string;
    readonly handlers: AcpClientHandlers;
    readonly limitShell?: LimitShell;
  }) {
    const {
      process: proc,
      initialize,
      version,
    } = await this.connect(params.cwd, params.handlers, params.limitShell, params.observer);
    const meta = buildSessionMeta(
      initialize,
      params.instructions,
      params.mcpServers.map(({ name }) => name),
    );
    try {
      const setup = await within(
        startupTimeout,
        params.resumeSessionId
          ? proc.resumeSession({
              sessionId: params.resumeSessionId,
              cwd: params.cwd,
              mcpServers: params.mcpServers,
              ...(meta !== undefined ? { meta } : null),
            })
          : proc.newSession({
              cwd: params.cwd,
              mcpServers: params.mcpServers,
              ...(meta !== undefined ? { meta } : null),
            }),
      );
      if (!setup)
        throw new AntigravityUnavailable("Antigravity CLI took too long to start the session.");
      const sessionId = setup.sessionId ?? params.resumeSessionId;
      if (!sessionId) throw new AntigravityUnavailable("Antigravity CLI returned no session ID.");
      return { process: proc, initialize, setup, sessionId, version };
    } catch (error) {
      await proc.close();
      if (error instanceof AntigravityUnavailable) throw error;
      if (isAuthRequiredError(error)) throw signedOut(this.env);
      const reason =
        proc.stderrTail.split("\n").at(-1) || (error instanceof Error ? error.message : "");
      throw new AntigravityUnavailable(
        `Antigravity CLI could not open the session.${reason ? ` It said: ${reason}` : ""}`,
      );
    }
  }

  /** What to call the model of a session. `used` tells what Antigravity's default stands for. */
  modelName(modelId = defaultModel, used?: string | null) {
    const models = this.#latest?.models ?? [];
    const named = (id: string) => models.find((entry) => entry.id === id)?.name;
    if (modelId !== defaultModel) return named(modelId);
    if (!used) return undefined;
    return `Default (${named(used) ?? used})`;
  }

  /** Whether a model has an effort/thinking setting. `undefined` until Antigravity has listed it. */
  hasEffort(modelId = defaultModel): boolean | undefined {
    const report = this.#latest;
    if (!report) return undefined;
    const target = modelId === defaultModel ? report.defaultModelId : modelId;
    const model = report.models.find(({ id }) => id === target);
    return model ? model.effortChoices.length > 0 : undefined;
  }
}
