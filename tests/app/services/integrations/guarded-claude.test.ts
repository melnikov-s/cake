import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

const launcher = resolve("scripts/guarded-claude");
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

// The guard is macOS's sandbox. Its `claude` here is a stand-in, and its home is temporary.
it.skipIf(process.platform !== "darwin")("lets a probe write only its own files", () => {
  const home = mkdtempSync(join(tmpdir(), "guarded-claude-"));
  homes.push(home);
  const config = join(home, ".claude");
  const bin = join(home, "bin");
  mkdirSync(join(config, "skills"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(config, "settings.json"), "mine");
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh
cd "$HOME/.claude"
echo changed > settings.json
echo changed > settings.json.tmp && mv -f settings.json.tmp settings.json
rm -f settings.json
mkdir skills/new commands
echo changed > CLAUDE.md
echo saved > transcript
echo "$# $2"
`,
    { mode: 0o755 },
  );

  const output = execFileSync(launcher, ["--flag", "two words"], {
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });

  expect(output).toBe("2 two words\n");
  expect(readFileSync(join(config, "settings.json"), "utf8")).toBe("mine");
  expect(readdirSync(join(config, "skills"))).toEqual([]);
  expect(readdirSync(config).sort()).toEqual([
    "settings.json",
    "settings.json.tmp",
    "skills",
    "transcript",
  ]);
});
