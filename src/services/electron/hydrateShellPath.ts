import { spawn } from "node:child_process";

// Finder/Dock launches inherit launchd's minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin), so
// CLIs installed by Homebrew, gcloud, nvm, etc. fail with ENOENT in child processes.
// Read the login shell's PATH once at startup and merge it into process.env.PATH.

const SENTINEL = "__CAKE_PATH__";
const PRINT_PATH_SCRIPT = `printf "${SENTINEL}%s${SENTINEL}" "$PATH"`;
const MACOS_FALLBACK_PATH_ENTRIES = ["/opt/homebrew/bin", "/usr/local/bin"] as const;
export const SHELL_PATH_TIMEOUT_MS = 2_500;

export type ShellPathResult =
  | { readonly kind: "resolved"; readonly path: string }
  | { readonly kind: "failed"; readonly reason: string };

export type ReadLoginShellPath = (shell: string, timeoutMs: number) => Promise<ShellPathResult>;

export interface HydrateShellPathOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
  readonly readLoginShellPath?: ReadLoginShellPath;
  readonly log?: (message: string) => void;
}

export type HydrateShellPathOutcome =
  | { readonly kind: "skipped" }
  | { readonly kind: "hydrated"; readonly path: string }
  | { readonly kind: "fallback"; readonly path: string; readonly reason: string };

export function shouldHydrateShellPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv) {
  return (
    platform === "darwin" &&
    env.CAKE_ELECTRON_SMOKE !== "1" &&
    env.NODE_ENV !== "test" &&
    env.VITEST === undefined
  );
}

/** Returns the PATH printed between sentinels, ignoring any profile output around it. */
export function parseSentinelPath(stdout: string): string | undefined {
  const start = stdout.indexOf(SENTINEL);
  if (start === -1) return undefined;
  const valueStart = start + SENTINEL.length;
  const end = stdout.indexOf(SENTINEL, valueStart);
  if (end === -1) return undefined;
  const path = stdout.slice(valueStart, end).trim();
  return path === "" ? undefined : path;
}

/** Joins PATH lists in priority order, dropping empty and repeated entries. */
export function mergePathEntries(...paths: ReadonlyArray<string | undefined>): string {
  const seen = new Set<string>();
  for (const path of paths) {
    for (const entry of path?.split(":") ?? []) {
      if (entry !== "") seen.add(entry);
    }
  }
  return [...seen].join(":");
}

export const readLoginShellPath: ReadLoginShellPath = (shell, timeoutMs) =>
  new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    const finish = (result: ShellPathResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    // Login (-l) but non-interactive (no -i): interactive profiles can prompt and hang.
    const child = spawn(shell, ["-lc", PRINT_PATH_SCRIPT], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    // Resolve on our own timer: a profile's background job can keep stdout open past exit.
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ kind: "failed", reason: `timed out after ${timeoutMs}ms` });
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      const path = parseSentinelPath(stdout);
      if (path !== undefined) finish({ kind: "resolved", path });
    });
    child.on("error", (error) => finish({ kind: "failed", reason: error.message }));
    child.on("close", (code, signal) => {
      const path = parseSentinelPath(stdout);
      finish(
        path === undefined
          ? { kind: "failed", reason: `no PATH output (exit ${code ?? signal})` }
          : { kind: "resolved", path },
      );
    });
  });

/** Never rejects: on shell failure it keeps the current PATH plus standard macOS fallbacks. */
export async function hydrateShellPath(
  options: HydrateShellPathOptions = {},
): Promise<HydrateShellPathOutcome> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (!shouldHydrateShellPath(platform, env)) return { kind: "skipped" };
  const log = options.log ?? ((message: string) => console.warn(message));
  const shell = env.SHELL || "/bin/zsh";
  const result = await (options.readLoginShellPath ?? readLoginShellPath)(
    shell,
    options.timeoutMs ?? SHELL_PATH_TIMEOUT_MS,
  ).catch((cause: unknown): ShellPathResult => ({ kind: "failed", reason: String(cause) }));
  const loginPath = result.kind === "resolved" ? result.path : undefined;
  const path = mergePathEntries(loginPath, env.PATH, MACOS_FALLBACK_PATH_ENTRIES.join(":"));
  env.PATH = path;
  if (result.kind === "resolved") return { kind: "hydrated", path };
  log(`[cake.main] Login shell PATH unavailable (${shell}: ${result.reason}); using fallbacks`);
  return { kind: "fallback", path, reason: result.reason };
}
