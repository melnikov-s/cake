import {
  CONFIG_DIR_NAME,
  getAgentDir,
  parseSessionEntries,
  SettingsManager,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { constants, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { Option, Schema } from "effect";

/** Pi resolves its own agent home. Cake must never overwrite its process environment. */
export const piAgentDirectory = () => resolve(getAgentDir());

const absolute = (value: string, cwd: string) =>
  resolve(
    cwd,
    value === "~" ? homedir() : value.startsWith("~/") ? join(homedir(), value.slice(2)) : value,
  );

/** Any rewrite of a settings file changes its inode, size or nanosecond modification time. */
const settingsFileVersion = (path: string) => {
  try {
    const { ino, size, mtimeNs } = statSync(path, { bigint: true });
    return `${ino}:${size}:${mtimeNs}`;
  } catch {
    return "absent";
  }
};

const configuredSessionDirectories = new Map<
  string,
  { readonly version: string; readonly sessionDir: string | undefined }
>();

/** Routing runs for every stored session, so parse Pi settings (under Pi's file lock) only
 * after one of the two settings files changes, not on every lookup. */
function configuredSessionDirectory(cwd: string, agentDir: string) {
  const key = `${agentDir}\0${resolve(cwd)}`;
  const version = [
    join(agentDir, "settings.json"),
    join(resolve(cwd), CONFIG_DIR_NAME, "settings.json"),
  ]
    .map(settingsFileVersion)
    .join("|");
  const cached = configuredSessionDirectories.get(key);
  if (cached?.version === version) return cached.sessionDir;
  // Like Pi CLI's startup selector, read project routing before runtime trust.
  // SettingsManager only reads configuration; no resource loader runs here.
  const sessionDir = SettingsManager.create(cwd, agentDir).getSessionDir();
  configuredSessionDirectories.set(key, { version, sessionDir });
  return sessionDir;
}

/** Read-only session routing, matching Pi CLI precedence before project trust. */
export function piProjectSessionDirectory(cwd: string, root: string) {
  const agentDir = piAgentDirectory();
  if (resolve(root) === join(agentDir, "sessions")) {
    const configured =
      process.env.PI_CODING_AGENT_SESSION_DIR || configuredSessionDirectory(cwd, agentDir);
    if (configured) return { directory: absolute(configured, cwd), shared: true };
  }
  // Pi does not export its directory encoder from the public SDK.
  const normalized = resolve(cwd);
  const encoded = `--${normalized.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return { directory: join(resolve(root), encoded), shared: false };
}

/** One SDK-owned discovery pass; the ID set lives only for this enumeration. */
export async function piSessionIdsForWorkingDirectory(
  cwd: string,
  directory: string,
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  // The public list API owns cwd normalization and malformed-session handling.
  // It reads bodies asynchronously with bounded concurrency; Cake keeps only IDs.
  const sessions = await SessionManager.list(cwd, directory, undefined, signal);
  return new Set(sessions.map((session) => session.id));
}

const sharedHeaderScanBytes = 1024 * 1024;
const decodeSessionHeader = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("session"),
    id: Schema.String,
    cwd: Schema.NonEmptyString,
  }),
);

const cwdKey = (value: string) => {
  const path = absolute(value.startsWith("file://") ? fileURLToPath(value) : value, process.cwd());
  return process.platform === "win32" ? path.toLowerCase() : path;
};

/** Pi's public findById scans a whole directory synchronously. For exact discovery,
 * read only the matched original and use Pi's parser on its first parsed entry. */
export async function piSessionFileMatchesWorkingDirectory(
  cwd: string,
  sessionId: string,
  path: string,
): Promise<boolean> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      if (!(await file.stat()).isFile()) return false;
      const matches = (line: string) => {
        const [entry] = parseSessionEntries(line);
        if (!entry) return undefined;
        const header = decodeSessionHeader(entry);
        return (
          Option.isSome(header) &&
          header.value.id === sessionId &&
          cwdKey(header.value.cwd) === cwdKey(cwd)
        );
      };
      const buffer = Buffer.allocUnsafe(4096);
      const decoder = new StringDecoder("utf8");
      let pending = "";
      for (let remaining = sharedHeaderScanBytes; remaining > 0;) {
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, remaining), null);
        if (bytesRead === 0) return matches(pending + decoder.end()) ?? false;
        remaining -= bytesRead;
        const lines = (pending + decoder.write(buffer.subarray(0, bytesRead))).split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          const match = matches(line);
          if (match !== undefined) return match;
        }
      }
      // Pi permits a final line without a newline at the scan boundary, but not beyond it.
      const { bytesRead } = await file.read(buffer, 0, 1, null);
      return bytesRead === 0 && matches(pending + decoder.end()) === true;
    } finally {
      await file.close();
    }
  } catch {
    // Like Pi discovery, an unreadable or malformed header proves no membership.
    return false;
  }
}
