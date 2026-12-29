import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const version = 1;

/** Which source functions each end-to-end spec called, at one commit. */
export interface Recording {
  readonly version: typeof version;
  readonly commit: string;
  readonly recordedAt: string;
  /** Specs that passed while they were recorded. The others are not here, so they always run. */
  readonly specs: readonly string[];
  /** By file, then by the index of the function: the specs, one bit each, in hexadecimal. */
  readonly functions: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

const git = (root: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

/**
 * In the Git directory that all worktrees of a repository share, so it is found from each of them,
 * belongs to no commit, and cannot come from another repository.
 */
const recordingPath = (root: string) =>
  join(resolve(root, git(root, "rev-parse", "--git-common-dir")), "cake-e2e-recording.json.gz");

export function saveRecording(root: string, recording: Recording) {
  const path = recordingPath(root);
  const partial = `${path}.${process.pid}`;
  writeFileSync(partial, gzipSync(JSON.stringify(recording)));
  // A check that reads it at this moment gets the old one or the new one.
  renameSync(partial, path);
  return path;
}

/** Combines what the programs of each spec wrote, one line for each function. */
export function combineRecording(
  directory: string,
  { commit, passed }: { readonly commit: string; readonly passed: readonly string[] },
): Recording {
  const written = new Set(existsSync(directory) ? readdirSync(directory) : []);
  // One that wrote nothing starts Cake in a way that is not recorded.
  const specs = passed.filter((spec) => written.has(`${basename(spec)}.used`)).sort();
  const functions: Record<string, Record<string, bigint>> = {};
  for (const [index, spec] of specs.entries())
    for (const line of new Set(
      readFileSync(join(directory, `${basename(spec)}.used`), "utf8").split("\n"),
    )) {
      const [, file, name] = /^(src\/.+)#(\d+)$/.exec(line) ?? [];
      if (!file || !name) continue;
      const masks = (functions[file] ??= {});
      masks[name] = (masks[name] ?? 0n) | (1n << BigInt(index));
    }
  return {
    version,
    commit,
    recordedAt: new Date().toISOString(),
    specs,
    functions: Object.fromEntries(
      Object.entries(functions).map(([file, masks]) => [
        file,
        Object.fromEntries(Object.entries(masks).map(([name, mask]) => [name, mask.toString(16)])),
      ]),
    ),
  };
}

/** Older ones describe too little of the code that a batch changes. */
const usableDays = 14;

/** The recording for a check, or why there is none that it can trust. */
export function loadRecording(
  root: string,
  base: string,
  { path = recordingPath(root), now = Date.now() } = {},
): { readonly recording: Recording } | { readonly problem: string } {
  if (!existsSync(path)) return { problem: "there is no recording of what they use" };
  let recording: Recording;
  try {
    recording = JSON.parse(gunzipSync(readFileSync(path)).toString("utf8"));
  } catch {
    return { problem: "the recording of what they use cannot be read" };
  }
  if (recording.version !== version)
    return { problem: "the recording of what they use has another format" };
  try {
    git(root, "merge-base", "--is-ancestor", recording.commit, base);
  } catch {
    return {
      problem: `they were recorded at ${recording.commit.slice(0, 9)}, which is not in this history`,
    };
  }
  if (now - Date.parse(recording.recordedAt) > usableDays * 24 * 60 * 60_000)
    return { problem: `their recording is older than ${usableDays} days` };
  return { recording };
}
