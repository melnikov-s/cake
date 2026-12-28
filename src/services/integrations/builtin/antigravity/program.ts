import { execFile } from "node:child_process";
import { access, constants, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { Option, Schema } from "effect";
import type { LimitShell } from "../../../../integration-sdk";

/**
 * The oldest Antigravity CLI that Cake supports.
 * `agy acp` 1.5.1 opened model access to every ACP client; older releases allowlist editors.
 */
export const minimumVersion = "1.5.1";
const promptSteeringRelease = [1, 5, 0] as const;
const eagerMcpRelease = [1, 5, 26] as const;
/** The first with `agy usage --json`. */
const usageRelease = "1.5.22";

/** A reason Antigravity cannot run, written for the user. */
export class AntigravityUnavailable extends Error {}

const missing = () =>
  new AntigravityUnavailable(
    "Antigravity CLI isn’t installed, or Cake can’t find it. Install it from https://antigravity.google/docs/getting-started, then try again.",
  );
const outdated = (version: string) =>
  new AntigravityUnavailable(
    `Antigravity CLI ${version} is too old. Cake needs ${minimumVersion} or later. Run agy update in Terminal, then try again.`,
  );

export const signedOut = (env: NodeJS.ProcessEnv) =>
  new AntigravityUnavailable(
    `Antigravity is signed out. Run agy login in Terminal, then try again.${
      env.GEMINI_API_KEY || env.GOOGLE_API_KEY
        ? " Cake doesn’t use the GEMINI_API_KEY or GOOGLE_API_KEY in your environment, because it would override your Google account sign-in."
        : ""
    }`,
  );

/**
 * Ambient Google / Gemini / Electron variables that would override the user's Google account
 * sign-in or interfere with the ACP subprocess.
 */
const removedEnvironmentKeys = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "BROWSER",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
  "CHROME_CRASHPAD_PIPE_NAME",
]);

/**
 * What `agy acp` inherits from Cake: the user's shell environment without ambient API keys or
 * Electron variables. Setting `SSH_CONNECTION` and `BROWSER=false` prevents `agy` from popping
 * up a browser window on its own when signed out while still letting it read the user's sign-in.
 */
export function antigravityEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const inherited: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env))
    if (!removedEnvironmentKeys.has(key.toUpperCase())) inherited[key] = value;
  return {
    ...inherited,
    SSH_CONNECTION: env.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    BROWSER: "false",
    PYTHONUNBUFFERED: "1",
  };
}

/**
 * `agy` runs every command as `zsh -c` in a terminal and finds `zsh` on `PATH`, whatever `SHELL`
 * says. That is not documented (checked with 1.6.4 on macOS; elsewhere Cake expects `bash`). An
 * MCP server can be a shell script too, but talks over pipes and must keep running.
 */
export async function limitedEnvironment(
  env: NodeJS.ProcessEnv,
  limitShell: LimitShell,
): Promise<NodeJS.ProcessEnv> {
  const shell = process.platform === "darwin" ? "/bin/zsh" : "/bin/bash";
  const directory = dirname(await limitShell(shell, { terminalOnly: true }));
  return { ...env, PATH: [directory, env.PATH].filter(Boolean).join(delimiter) };
}

const homeDirectory = (env: NodeJS.ProcessEnv) => env.HOME ?? homedir();
const defaultGeminiDirectory = (env: NodeJS.ProcessEnv) =>
  join(homeDirectory(env), ".gemini").normalize("NFC");
const geminiDirectory = (env: NodeJS.ProcessEnv) =>
  env.GEMINI_HOME?.normalize("NFC") ?? defaultGeminiDirectory(env);
export const appDataDirectory = (env: NodeJS.ProcessEnv) =>
  join(geminiDirectory(env), "antigravity-cli");

export function parseVersion(
  version: string | null | undefined,
): readonly [number, number, number] | undefined {
  const match = /^(?:v|agy_acp_server_)?(\d+)\.(\d+)\.(\d+)/.exec(version?.trim() ?? "");
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

export function compareVersions(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function isOlder(version: string, than: string) {
  const left = parseVersion(version);
  const right = parseVersion(than);
  if (!left || !right) return false;
  return compareVersions(left, right) < 0;
}

export function supportsPromptSteer(version: string | null | undefined): boolean {
  const parsed = parseVersion(version);
  return parsed !== undefined && compareVersions(parsed, promptSteeringRelease) >= 0;
}

export function supportsEagerMcp(version: string | null | undefined): boolean {
  const parsed = parseVersion(version);
  return parsed !== undefined && compareVersions(parsed, eagerMcpRelease) >= 0;
}

/** `CAKE_ANTIGRAVITY_EXECUTABLE` names one exact program, and nothing else is then tried. */
async function locate(env: NodeJS.ProcessEnv): Promise<string> {
  const chosen = env.CAKE_ANTIGRAVITY_EXECUTABLE;
  const directories = [
    ...(env.PATH ?? "").split(delimiter).filter(Boolean),
    // Where Google's installer puts it, in case the shell's PATH was not read.
    join(homeDirectory(env), ".local/bin"),
  ];
  for (const candidate of chosen
    ? [chosen]
    : directories.map((directory) => join(directory, "agy")))
    try {
      await access(candidate, constants.X_OK);
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      // Try the next place.
    }
  throw missing();
}

const run = promisify(execFile);
const versions = new Map<string, string>();

/** The user's `agy`, once it is known to be recent enough. */
export async function findAntigravity(env: NodeJS.ProcessEnv): Promise<{
  readonly path: string;
  readonly version: string;
}> {
  const path = await locate(env);
  const file = await realpath(path);
  const key = `${file}\0${(await stat(file)).mtimeMs}`;
  let version = versions.get(key);
  if (!version) {
    const { stdout } = await run(path, ["--version"], {
      env: antigravityEnvironment(env),
      timeout: 20_000,
    }).catch((error: Error) => {
      throw new AntigravityUnavailable(
        `Antigravity CLI could not start. Run agy in Terminal to see why. (${error.message.split("\n")[0]})`,
      );
    });
    version = /\d+\.\d+\.\d+/.exec(stdout)?.[0];
    if (!version)
      throw new AntigravityUnavailable(
        `${path} doesn’t look like Antigravity CLI. Check what it is.`,
      );
    versions.set(key, version);
  }
  if (isOlder(version, minimumVersion)) throw outdated(version);
  return { path, version };
}

/**
 * What `agy usage --json` prints. It makes no model call. `undefined` with a `GEMINI_HOME` of the
 * user's own: the command ignores it (checked with 1.6.4), so this could be another account.
 */
export async function readUsage(
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (resolve(geminiDirectory(env)) !== resolve(defaultGeminiDirectory(env))) return undefined;
  const { path, version } = await findAntigravity(env);
  if (isOlder(version, usageRelease))
    throw new AntigravityUnavailable(
      `Plan usage needs Antigravity CLI ${usageRelease} or later. Run agy update in Terminal, then try again.`,
    );
  const { stdout } = await run(path, ["usage", "--json"], {
    cwd: homeDirectory(env),
    env: antigravityEnvironment(env),
    timeout: 45_000,
    signal,
  }).catch(() => {
    signal?.throwIfAborted();
    // The program's own error can name the account.
    throw usageUnavailable();
  });
  return stdout;
}

export const usageUnavailable = () =>
  new AntigravityUnavailable(
    "Antigravity didn’t report plan usage. Run agy usage in Terminal to see why.",
  );

const AccountEmailFile = Schema.fromJsonString(
  Schema.Struct({
    active: Schema.optional(Schema.NullOr(Schema.String)),
    id_token_email: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
const decodeAccountEmail = Schema.decodeUnknownOption(AccountEmailFile);

/** Best-effort read of the active Google email stored locally by `agy`. Never reads secrets. */
export async function readAccountEmail(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const gemini = geminiDirectory(env);
  const data = appDataDirectory(env);
  for (const file of [
    join(gemini, "google_accounts.json"),
    join(data, "antigravity-oauth-token-unified"),
    join(data, "antigravity-oauth-token"),
  ]) {
    const source = await readFile(file, "utf8").catch(() => undefined);
    if (!source) continue;
    const parsed = Option.getOrUndefined(decodeAccountEmail(source));
    const email = parsed?.active?.trim() || parsed?.id_token_email?.trim();
    if (email) return email;
  }
  return undefined;
}

/** Formats the plan tier and email shown in Settings → Integrations. */
export function accountLabel(tierName?: string, email?: string): string | undefined {
  const parts = [tierName?.trim(), email?.trim()].filter(Boolean);
  return parts.length ? parts.join(" · ") : undefined;
}
