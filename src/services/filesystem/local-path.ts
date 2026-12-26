import { homedir } from "node:os";
import { join } from "node:path";

/** Expands a leading `~` as agents write it in prose; every other path is returned unchanged. */
export function expandHomePath(path: string) {
  if (path === "~") return homedir();
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/** The path as written, then with its percent-encoding decoded: agents and Markdown both write
 * `a%20b.png` for `a b.png`, but a file can also have a literal `%` in its name. */
export function pathSpellings(path: string) {
  try {
    const decoded = decodeURIComponent(path);
    return decoded === path || decoded.includes("\0") ? [path] : [path, decoded];
  } catch {
    return [path];
  }
}
