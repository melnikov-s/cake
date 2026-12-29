import { type ExecFileException, execFile } from "node:child_process";
import { access, constants, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { AccountInfo } from "@anthropic-ai/claude-agent-sdk";
import { Option, Schema } from "effect";
import type { OpenSessionRequest } from "../../../../integration-sdk";

/** The oldest Claude Code that Cake supports. It must read AGENTS.md by itself. */
export const minimumVersion = "2.1.327";

/** A reason Claude cannot run, written for the user. */
export class ClaudeUnavailable extends Error {}

const missing = () =>
  new ClaudeUnavailable(
    "Claude Code isn’t installed, or Cake can’t find it. Install it from https://code.claude.com/docs/en/setup, then try again.",
  );
const outdated = (version: string) =>
  new ClaudeUnavailable(
    `Claude Code ${version} is too old. Cake needs ${minimumVersion} or later. Run claude update in Terminal, then try again.`,
  );
export const signedOut = (env: NodeJS.ProcessEnv) =>
  new ClaudeUnavailable(
    `Claude Code is signed out. Run claude auth login in Terminal, then try again.${
      env.ANTHROPIC_API_KEY
        ? " Cake doesn’t use the ANTHROPIC_API_KEY in your environment, because it would be billed instead of your plan. To use a key, add it to Claude Code’s own settings."
        : ""
    }`,
  );

/** Set by a Claude Code session that started Cake. A child would act as part of that session. */
const parentSession = [
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
];

/**
 * What Claude Code inherits from Cake: everything the user's shell sets, except an API key.
 * `ANTHROPIC_API_KEY` outranks the user's sign-in, so passing it on would move their usage
 * from their plan to pay-as-you-go billing without telling them.
 */
export function claudeEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const inherited = { ...env };
  for (const name of ["ANTHROPIC_API_KEY", "ELECTRON_RUN_AS_NODE", ...parentSession])
    delete inherited[name];
  return {
    ...inherited,
    CLAUDE_AGENT_SDK_CLIENT_APP: "cake",
    // A question can wait for hours. Never move the call that asks it to the background.
    CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: "0",
    // It then says when no turn follows by itself, for example one about a background command.
    CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: "1",
  };
}

export const homeDirectory = (env: NodeJS.ProcessEnv) => env.HOME ?? homedir();
export const configDirectory = (env: NodeJS.ProcessEnv) =>
  (env.CLAUDE_CONFIG_DIR ?? join(homeDirectory(env), ".claude")).normalize("NFC");

/** `CAKE_CLAUDE_EXECUTABLE` names one exact program, and nothing else is then tried. */
async function locate(env: NodeJS.ProcessEnv): Promise<string> {
  const chosen = env.CAKE_CLAUDE_EXECUTABLE;
  const directories = [
    ...(env.PATH ?? "").split(delimiter).filter(Boolean),
    // Where Anthropic's installers put it, in case the shell's PATH was not read.
    join(homeDirectory(env), ".local/bin"),
    join(homeDirectory(env), ".claude/local"),
  ];
  for (const path of chosen ? [chosen] : directories.map((directory) => join(directory, "claude")))
    try {
      await access(path, constants.X_OK);
      if ((await stat(path)).isFile()) return path;
    } catch {
      // Try the next place.
    }
  throw missing();
}

const run = promisify(execFile);
const versions = new Map<string, string>();
const versionTimeout = 20_000;

/** How a program that was only asked for its version failed, with the end of what it said. */
export function startFailure(error: ExecFileException, timeout = versionTimeout): string {
  // Without an exit code or a signal the system could not run it, and the message says why.
  const how =
    error.killed && error.signal
      ? `it didn’t answer within ${timeout / 1_000} seconds`
      : error.signal
        ? `it was stopped by ${error.signal}`
        : Number.isInteger(error.code)
          ? `it ended with exit code ${error.code}`
          : error.message.split("\n")[0];
  const said = error.stderr
    ?.toString()
    .trim()
    .split(/\s*\n\s*/)
    .slice(-3)
    .join(" ")
    .slice(-500);
  return said ? `${how} and said: ${said}` : `${how}`;
}

function isOlder(version: string, than: string) {
  const [left, right] = [version, than].map((value) => value.split(".").map(Number));
  for (const [index, part] of (right ?? []).entries()) {
    const difference = (left?.[index] ?? 0) - part;
    if (difference) return difference < 0;
  }
  return false;
}

/** The user's `claude`, once it is known to be recent enough. */
export async function findClaude(env: NodeJS.ProcessEnv): Promise<string> {
  const path = await locate(env);
  // An update replaces the file behind the same path.
  const file = await realpath(path);
  const key = `${file}\0${(await stat(file)).mtimeMs}`;
  let version = versions.get(key);
  if (!version) {
    const { stdout } = await run(path, ["--version"], {
      env: claudeEnvironment(env),
      timeout: versionTimeout,
    }).catch((error: ExecFileException) => {
      throw new ClaudeUnavailable(
        `Claude Code could not start. Run claude in Terminal to see why. (${startFailure(error)})`,
      );
    });
    version = /\d+\.\d+\.\d+/.exec(stdout)?.[0];
    if (!version)
      throw new ClaudeUnavailable(`${path} doesn’t look like Claude Code. Check what it is.`);
    versions.set(key, version);
  }
  if (isOlder(version, minimumVersion)) throw outdated(version);
  return path;
}

const providers = new Map([
  ["bedrock", "Amazon Bedrock"],
  ["vertex", "Google Vertex AI"],
  ["foundry", "Microsoft Foundry"],
  ["gateway", "Organization gateway"],
]);

/** What Claude Code reports for a claude.ai sign-in, as opposed to a token from elsewhere. */
const planTokens = new Set(["claude.ai", "oauth", "none"]);
const usesKey = ({ apiKeySource }: AccountInfo) =>
  apiKeySource !== undefined && apiKeySource !== "none" && apiKeySource !== "oauth";
const usesToken = ({ tokenSource }: AccountInfo) =>
  tokenSource !== undefined && !planTokens.has(tokenSource);
const usesProvider = ({ apiProvider }: AccountInfo) =>
  apiProvider !== undefined && apiProvider !== "firstParty";

/** Whether usage counts against the user's Claude plan. An unclear report counts as no. */
export const billedToPlan = (account: AccountInfo) =>
  !usesProvider(account) &&
  !usesKey(account) &&
  !usesToken(account) &&
  account.subscriptionType !== undefined &&
  !/\bapi\b/i.test(account.subscriptionType);

/** Only an explicit "none" proves that nobody is signed in; older reports leave fields out. */
export const isSignedOut = (account: AccountInfo) =>
  account.tokenSource === "none" && accountLabel(account) === undefined;

/** Who pays, in a few words. A key or token comes first, because it is what is charged. */
export function accountLabel(account: AccountInfo): string | undefined {
  const { apiProvider = "", apiKeySource, tokenSource, subscriptionType, email } = account;
  if (usesProvider(account)) return providers.get(apiProvider) ?? apiProvider;
  const plan = subscriptionType?.replace(/^claude\s+/i, "");
  const source = usesKey(account)
    ? `API key from ${apiKeySource}`
    : usesToken(account)
      ? `${/api_?key/i.test(tokenSource ?? "") ? "API key" : "Token"} from ${tokenSource}`
      : plan && `${plan.charAt(0).toUpperCase()}${plan.slice(1)} plan`;
  const label = [source, email ?? account.organization].filter(Boolean).join(" · ");
  return label || (tokenSource === "none" ? undefined : tokenSource);
}

const agentsPlugins = ["cc-plugin-agents-md@builtin", "agents-md@builtin"];
const UserSettings = Schema.fromJsonString(
  Schema.Struct({
    alwaysThinkingEnabled: Schema.optional(Schema.Boolean),
    enabledPlugins: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
    env: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  }),
);
async function readUserSettings(env: NodeJS.ProcessEnv) {
  const source = await readFile(join(configDirectory(env), "settings.json"), "utf8").catch(
    () => "{}",
  );
  return Option.getOrUndefined(Schema.decodeUnknownOption(UserSettings)(source));
}

/** The two choices in the user's Claude settings that Cake would otherwise override. */
export async function userChoices(env: NodeJS.ProcessEnv) {
  const settings = await readUserSettings(env);
  return {
    thinking: settings?.alwaysThinkingEnabled !== false,
    /** Claude Code reads AGENTS.md itself unless the user disabled the plugin that does it. */
    readsAgentsFile: !agentsPlugins.some((id) => settings?.enabledPlugins?.[id] === false),
  };
}
/**
 * The program that Claude Code runs every command in, also in the background and for Monitor.
 * Hooks and MCP servers don't use it.
 */
export const shellVariable = "CLAUDE_CODE_SHELL";
/** The shell that Claude Code would choose. It runs only these two kinds. */
export async function claudeShell(env: NodeJS.ProcessEnv): Promise<string> {
  const settings = await readUserSettings(env);
  for (const choice of [settings?.env?.[shellVariable], env[shellVariable], env.SHELL])
    if (
      Schema.is(Schema.String)(choice) &&
      isAbsolute(choice) &&
      /^(?:ba|z)sh$/.test(basename(choice))
    )
      try {
        await access(choice, constants.X_OK);
        return choice;
      } catch {
        // Claude Code takes another one too.
      }
  return process.platform === "darwin" ? "/bin/zsh" : "/bin/bash";
}

/**
 * For a session that starts with only what Cake tells it. Claude Code reads its instruction files
 * before Cake can change its settings, so these have to be there when it starts.
 */
export const minimalEnvironment = {
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  // How to commit and open pull requests.
  CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: "1",
};

/** Has Claude read AGENTS.md as well as CLAUDE.md. It skips a file that it already loaded. */
const agentsFileSettings = {
  pluginConfigs: {
    "cc-plugin-agents-md@builtin": { options: { instructionFiles: "claude-md-and-agents-md" } },
  },
};

/** What Cake sets in every session, on top of the user's own settings. */
export const sessionSettings = ({
  continueElsewhere,
  minimalContext,
}: Pick<OpenSessionRequest, "continueElsewhere" | "minimalContext">) => ({
  ...(minimalContext ? null : agentsFileSettings),
  // A permanent chat goes on in a new session instead.
  ...(continueElsewhere ? { autoCompactEnabled: false } : null),
});
