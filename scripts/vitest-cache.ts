import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

/** About 230 MB. A branch that ran every test a few times wrote up to 10,800 files. */
const defaultMaxFiles = 10_000;
/** Longer than any test run, so no run still reads a folder when it is deleted. */
const retireAfterMs = 3 * 60 * 60_000;

/**
 * Where Vitest keeps compiled modules between runs. It never deletes any, and it compiles a
 * module again for every edit, config change and checkout path. So each checkout has its own
 * cache, which goes away with the worktree, in numbered folders. A run that finds the newest
 * folder full starts the next one. The full one is deleted later, because a test fails if a file
 * disappears while it is being loaded. If both are full before that, runs do without a cache.
 */
export function vitestCache(checkout: string, now = Date.now(), maxFiles = defaultMaxFiles) {
  const cache = join(checkout, ".vitest-cache");
  mkdirSync(cache, { recursive: true });
  const folder = (number: number) => join(cache, String(number));
  const numbers = readdirSync(cache)
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .sort((a, b) => a - b);
  let newest = numbers.pop() ?? 1;
  mkdirSync(folder(newest), { recursive: true });

  if (numbers.length > 0 && now - statSync(folder(newest)).birthtimeMs > retireAfterMs)
    for (const number of numbers.splice(0))
      rmSync(folder(number), { recursive: true, force: true });

  if (readdirSync(folder(newest)).length >= maxFiles) {
    if (numbers.length > 0) return { fsModuleCache: false };
    newest += 1;
    mkdirSync(folder(newest), { recursive: true });
  }
  return { fsModuleCache: true, fsModuleCachePath: folder(newest) };
}
