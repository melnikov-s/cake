import { chmod, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, Stream } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";
import { Terminal } from "../../src/services/terminal/Terminal";
import { makeTerminalLive } from "../../src/services/terminal/TerminalLive";
import { fakeProjectAccess } from "../helpers/fakes/projectAccess";

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Like zsh while it runs its startup files. One that stays keeps Cake's process from ending. */
it.each(["open", "closed"])(
  "ends a shell that ignores the hang-up when Cake quits, with its terminal %s",
  async (state) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "cake-terminal-shutdown-")));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const shell = join(root, "shell.sh");
    await writeFile(
      shell,
      "#!/bin/sh\ntrap '' HUP\necho \"pid=$$;\"\nwhile :; do sleep 0.1; done\n",
    );
    await chmod(shell, 0o755);
    vi.stubEnv("SHELL", shell);
    onTestFinished(() => void vi.unstubAllEnvs());
    const pid = await Effect.runPromise(
      Effect.gen(function* () {
        const terminal = yield* Terminal;
        let terminalId = "";
        let output = "";
        yield* terminal.events(1).pipe(
          Stream.tap((event) =>
            event.type === "renderer-events-ready"
              ? terminal.open(1, { workingDirectory: root }, 80, 24).pipe(
                  Effect.tap((opened) =>
                    Effect.sync(() => {
                      terminalId = opened.terminalId;
                    }),
                  ),
                )
              : Effect.sync(() => {
                  if (event.type === "terminal-data") output += event.data;
                }),
          ),
          Stream.takeUntil(() => /pid=\d+;/.test(output)),
          Stream.runDrain,
        );
        const pid = Number(/pid=(\d+);/.exec(output)?.[1]);
        if (state === "closed") yield* terminal.close(1, terminalId);
        expect(isRunning(pid)).toBe(true);
        return pid;
      }).pipe(
        Effect.provide(
          makeTerminalLive().pipe(
            Layer.provide(fakeProjectAccess({ isAllowed: () => Effect.succeed(true) })),
          ),
        ),
        Effect.scoped,
      ),
    );
    await expect.poll(() => isRunning(pid)).toBe(false);
  },
);
