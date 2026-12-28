import { execFileSync } from "node:child_process";
import { delimiter, dirname } from "node:path";

/**
 * On macOS `/usr/bin/git` is a launcher for the real Git, and the system checks it
 * again on every call. The hundreds of calls in the tests keep that check so busy
 * that starting any new program on the computer can take a minute.
 */
export function pathWithRealGit() {
  const path = process.env.PATH ?? "";
  if (process.platform !== "darwin") return path;
  try {
    const git = execFileSync("xcrun", ["--find", "git"], { encoding: "utf8" }).trim();
    return `${dirname(git)}${delimiter}${path}`;
  } catch {
    return path;
  }
}
