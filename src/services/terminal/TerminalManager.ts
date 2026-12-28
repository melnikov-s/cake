import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { basename } from "node:path";
import { spawn, type IPty } from "node-pty";
export type TerminalManagerEvent =
  | { type: "data"; ownerId: number; terminalId: string; data: string }
  | { type: "exit"; ownerId: number; terminalId: string; exitCode: number };

interface TerminalProcess {
  ownerId: number;
  workingDirectory: string;
  shell: string;
  process: IPty;
}

/** How long a shell may take to save its history after a hang-up. */
const hangUpGraceMs = 1_000;

/** Owns lazy Working Directory-scoped pseudo terminals and guarantees process cleanup. */
export class TerminalManager {
  private readonly terminals = new Map<string, TerminalProcess>();
  /** Every shell that has not exited, also after its terminal was closed. */
  private readonly running = new Map<IPty, Promise<void>>();

  constructor(private readonly emit: (event: TerminalManagerEvent) => void) {}

  open(ownerId: number, workingDirectory: string, cols: number, rows: number) {
    const shell =
      process.env.SHELL ||
      (process.platform === "win32"
        ? process.env.COMSPEC || "powershell.exe"
        : process.platform === "darwin"
          ? "/bin/zsh"
          : "/bin/bash");
    const terminalId = randomUUID();
    const terminal = spawn(shell, [], {
      name: "xterm-256color",
      cols,
      rows,
      cwd: workingDirectory || homedir(),
      env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
    });
    this.terminals.set(terminalId, {
      ownerId,
      workingDirectory,
      shell: normalizeProcessName(shell),
      process: terminal,
    });
    terminal.onData((data) => {
      for (let offset = 0; offset < data.length; offset += 262_144)
        this.emit({
          type: "data",
          ownerId,
          terminalId,
          data: data.slice(offset, offset + 262_144),
        });
    });
    const exited = Promise.withResolvers<void>();
    this.running.set(terminal, exited.promise);
    terminal.onExit(({ exitCode }) => {
      this.running.delete(terminal);
      exited.resolve();
      this.terminals.delete(terminalId);
      this.emit({ type: "exit", ownerId, terminalId, exitCode });
    });
    return { terminalId, shell: basename(shell) };
  }

  write(ownerId: number, terminalId: string, data: string) {
    this.owned(ownerId, terminalId).process.write(data);
  }

  resize(ownerId: number, terminalId: string, cols: number, rows: number) {
    this.owned(ownerId, terminalId).process.resize(cols, rows);
  }

  runningProgramCount(workingDirectory: string) {
    let count = 0;
    for (const terminal of this.terminals.values()) {
      if (
        terminal.workingDirectory === workingDirectory &&
        normalizeProcessName(terminal.process.process) !== terminal.shell
      )
        count += 1;
    }
    return count;
  }

  close(ownerId: number, terminalId: string) {
    const terminal = this.owned(ownerId, terminalId);
    this.terminals.delete(terminalId);
    terminal.process.kill();
  }

  closeWorkingDirectory(workingDirectory: string) {
    for (const [terminalId, terminal] of this.terminals) {
      if (terminal.workingDirectory !== workingDirectory) continue;
      this.terminals.delete(terminalId);
      terminal.process.kill();
    }
  }

  closeOwner(ownerId: number) {
    for (const [terminalId, terminal] of this.terminals) {
      if (terminal.ownerId !== ownerId) continue;
      this.terminals.delete(terminalId);
      terminal.process.kill();
    }
  }

  /**
   * A shell that still runs its startup files ignores a hang-up. node-pty waits for every shell when
   * the process ends, so one that stays would keep Cake from quitting.
   */
  async disposeAll() {
    this.terminals.clear();
    for (const shell of this.running.keys()) shell.kill();
    let grace: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(this.running.values()),
      new Promise((resolve) => {
        grace = setTimeout(resolve, hangUpGraceMs);
      }),
    ]);
    clearTimeout(grace);
    // Windows has no signals, and there the first call already ended the shell.
    if (process.platform !== "win32")
      for (const shell of this.running.keys()) shell.kill("SIGKILL");
  }

  private owned(ownerId: number, terminalId: string) {
    const terminal = this.terminals.get(terminalId);
    if (!terminal || terminal.ownerId !== ownerId) throw new Error("Terminal is unavailable");
    return terminal;
  }
}

function normalizeProcessName(name: string) {
  return basename(name.trim().replace(/^-/, ""))
    .toLowerCase()
    .replace(/\.exe$/, "");
}
