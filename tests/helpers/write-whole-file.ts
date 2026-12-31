import { renameSync, writeFileSync } from "node:fs";

/** Another process that waits for `path` to exist never sees it empty or half written. */
export function writeWholeFile(path: string, content: string) {
  const partial = `${path}.partial`;
  writeFileSync(partial, content);
  renameSync(partial, path);
}
