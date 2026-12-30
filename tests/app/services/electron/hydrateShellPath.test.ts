import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  hydrateShellPath,
  mergePathEntries,
  parseSentinelPath,
  readLoginShellPath,
  shouldHydrateShellPath,
  type ReadLoginShellPath,
} from "../../../../src/services/electron/hydrateShellPath";

const darwinEnv = (overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  PATH: "/usr/bin:/bin",
  SHELL: "/bin/zsh",
  ...overrides,
});

describe("login shell PATH hydration", () => {
  it("reads PATH strictly between sentinels despite profile noise", () => {
    expect(parseSentinelPath("__CAKE_PATH__/a:/b__CAKE_PATH__")).toBe("/a:/b");
    expect(
      parseSentinelPath(
        "Welcome!\nnvm: using node 20\n__CAKE_PATH__/opt/homebrew/bin:/usr/bin__CAKE_PATH__\nbye /x:/y",
      ),
    ).toBe("/opt/homebrew/bin:/usr/bin");
    expect(parseSentinelPath("/usr/bin:/bin")).toBeUndefined();
    expect(parseSentinelPath("__CAKE_PATH__/usr/bin")).toBeUndefined();
    expect(parseSentinelPath("__CAKE_PATH____CAKE_PATH__")).toBeUndefined();
  });

  it("merges PATH lists in priority order without duplicates or empty entries", () => {
    expect(
      mergePathEntries("/opt/homebrew/bin:/usr/bin::/sdk/bin", "/usr/bin:/bin", undefined, "/bin"),
    ).toBe("/opt/homebrew/bin:/usr/bin:/sdk/bin:/bin");
  });

  it("only runs for macOS desktop launches outside tests and smoke runs", () => {
    expect(shouldHydrateShellPath("darwin", {})).toBe(true);
    expect(shouldHydrateShellPath("linux", {})).toBe(false);
    expect(shouldHydrateShellPath("win32", {})).toBe(false);
    expect(shouldHydrateShellPath("darwin", { CAKE_ELECTRON_SMOKE: "1" })).toBe(false);
    expect(shouldHydrateShellPath("darwin", { NODE_ENV: "test" })).toBe(false);
    expect(shouldHydrateShellPath("darwin", { VITEST: "true" })).toBe(false);
  });

  it("skips without spawning a shell when hydration does not apply", async () => {
    const read = vi.fn<ReadLoginShellPath>();
    const env = darwinEnv({ VITEST: "true" });
    await expect(
      hydrateShellPath({ platform: "darwin", env, readLoginShellPath: read }),
    ).resolves.toEqual({ kind: "skipped" });
    const linuxEnv = darwinEnv();
    await expect(
      hydrateShellPath({ platform: "linux", env: linuxEnv, readLoginShellPath: read }),
    ).resolves.toEqual({ kind: "skipped" });
    expect(read).not.toHaveBeenCalled();
    expect(env.PATH).toBe("/usr/bin:/bin");
    expect(linuxEnv.PATH).toBe("/usr/bin:/bin");
  });

  it("puts login shell entries first, then existing PATH, then macOS fallbacks", async () => {
    const env = darwinEnv({ SHELL: "/bin/bash" });
    const read = vi.fn<ReadLoginShellPath>(async () => ({
      kind: "resolved",
      path: "/Users/me/google-cloud-sdk/bin:/usr/local/bin:/usr/bin",
    }));
    const outcome = await hydrateShellPath({
      platform: "darwin",
      env,
      timeoutMs: 2_000,
      readLoginShellPath: read,
    });
    const expected =
      "/Users/me/google-cloud-sdk/bin:/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin";
    expect(read).toHaveBeenCalledWith("/bin/bash", 2_000);
    expect(outcome).toEqual({ kind: "hydrated", path: expected });
    expect(env.PATH).toBe(expected);
  });

  it("falls back to existing PATH plus macOS fallbacks when the shell fails or throws", async () => {
    const log = vi.fn();
    const failedEnv = darwinEnv({ SHELL: "" });
    const failingRead = vi.fn<ReadLoginShellPath>(async () => ({
      kind: "failed",
      reason: "timed out after 2500ms",
    }));
    await expect(
      hydrateShellPath({
        platform: "darwin",
        env: failedEnv,
        readLoginShellPath: failingRead,
        log,
      }),
    ).resolves.toEqual({
      kind: "fallback",
      path: "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin",
      reason: "timed out after 2500ms",
    });
    expect(failingRead).toHaveBeenCalledWith("/bin/zsh", 2_500);
    expect(failedEnv.PATH).toBe("/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin");
    expect(log).toHaveBeenCalledOnce();

    const thrownEnv = darwinEnv();
    await expect(
      hydrateShellPath({
        platform: "darwin",
        env: thrownEnv,
        readLoginShellPath: () => Promise.reject(new Error("boom")),
        log,
      }),
    ).resolves.toMatchObject({ kind: "fallback", reason: "Error: boom" });
    expect(thrownEnv.PATH).toBe("/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin");
  });

  it.skipIf(process.platform === "win32")(
    "reads a real login shell, ignoring profile noise, and bounds hung shells",
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "cake-shell-path-"));
      const script = (name: string, body: string) => {
        const path = join(directory, name);
        writeFileSync(path, `#!/bin/sh\n${body}\n`);
        chmodSync(path, 0o755);
        return path;
      };
      const noisyShell = script(
        "noisy",
        'echo "profile noise /bad:/path"\nPATH=/sdk/bin:$PATH exec /bin/sh "$@"',
      );
      const hungShell = script("hung", "exec sleep 30");
      onTestFinished(() => rmSync(directory, { recursive: true, force: true }));

      const resolved = await readLoginShellPath(noisyShell, 2_500);
      expect(resolved.kind).toBe("resolved");
      expect(resolved.kind === "resolved" && resolved.path.split(":").includes("/sdk/bin")).toBe(
        true,
      );
      await expect(readLoginShellPath(join(directory, "missing"), 2_500)).resolves.toMatchObject({
        kind: "failed",
      });
      const started = Date.now();
      await expect(readLoginShellPath(hungShell, 200)).resolves.toEqual({
        kind: "failed",
        reason: "timed out after 200ms",
      });
      // test-time: watchdog — Bound the real hung shell process; fake clocks cannot interrupt that process.
      expect(Date.now() - started).toBeLessThan(2_000);
    },
  );
});
