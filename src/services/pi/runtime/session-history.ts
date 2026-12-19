import { SessionManager } from "@earendil-works/pi-coding-agent";
import { lstatSync } from "node:fs";
import { dirname } from "node:path";

function transcriptVersion(file: string) {
  const info = lstatSync(file, { bigint: true });
  if (!info.isFile() || info.size === 0n)
    throw new Error(`Pi Session transcript requires a nonempty regular file: ${file}`);
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

/** One cold observation can hand Pi's already parsed history to runtime startup.
 * The observation owns disposal, even if its live acquisition never starts. */
export class SessionHistoryHandoff {
  #closed = false;
  #history?: {
    readonly file: string;
    readonly cwd: string;
    readonly sessionId: string;
    readonly version: string;
    readonly manager: SessionManager;
  };

  prepare(file: string, cwd: string, sessionId: string): SessionManager {
    const version = transcriptVersion(file);
    const manager = openVerifiedFile(file, cwd, sessionId);
    if (!this.#closed) this.#history = { file, cwd, sessionId, version, manager };
    return manager;
  }

  take(file: string, cwd: string, sessionId: string): SessionManager {
    const history = this.#history;
    this.clear();
    const version = transcriptVersion(file);
    return history &&
      history.file === file &&
      history.cwd === cwd &&
      history.sessionId === sessionId &&
      history.version === version
      ? history.manager
      : openVerifiedFile(file, cwd, sessionId);
  }

  clear(): void {
    this.#closed = true;
    this.#history = undefined;
  }
}

export function openExisting(file: string, cwd: string, sessionId: string): SessionManager {
  // Pi initializes an empty path on open. A cold read must never repair or create history.
  transcriptVersion(file);
  return openVerifiedFile(file, cwd, sessionId);
}

function openVerifiedFile(file: string, cwd: string, sessionId: string): SessionManager {
  const manager = SessionManager.open(file, dirname(file), cwd);
  if (manager.getSessionId() !== sessionId)
    throw new Error(`Pi Session transcript ID does not match ${sessionId}: ${file}`);
  return manager;
}
