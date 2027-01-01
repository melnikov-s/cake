import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { shell } from "electron";
import { FILE_HEAD_BYTES, isPassiveDocument } from "../filesystem/file-kinds";
import { openLinkedFile } from "../filesystem/linked-files";

/** macOS keeps "Always open with" for one file in this attribute. A file can name any app there. */
const ownAppAttribute = "com.apple.LaunchServices.OpenWith";

async function choosesOwnApp(path: string) {
  if (process.platform !== "darwin") return false;
  const { stdout } = await promisify(execFile)("/usr/bin/xattr", [path]);
  return stdout.split("\n").includes(ownAppAttribute);
}

/** Agents write links, so a click may open a document but must never run something. */
async function opensSafely({ path, handle, metadata }: Awaited<ReturnType<typeof openLinkedFile>>) {
  if (!metadata.isFile() || (metadata.mode & 0o111n) !== 0n) return false;
  const head = Buffer.alloc(FILE_HEAD_BYTES);
  const { bytesRead } = await handle.read(head, 0, head.length, 0);
  if (!isPassiveDocument(path, head.subarray(0, bytesRead))) return false;
  return !(await choosesOwnApp(path).catch(() => true));
}

/** Opens a passive document in its default app, and shows everything else in Finder. */
export async function openInDefaultApp(token: string): Promise<"app" | "finder"> {
  const file = await openLinkedFile(token);
  try {
    if (!(await opensSafely(file))) {
      shell.showItemInFolder(file.path);
      return "finder";
    }
    const failure = await shell.openPath(file.path);
    if (failure) throw new Error(failure);
    return "app";
  } finally {
    await file.handle.close();
  }
}

export async function showInFinder(token: string) {
  const file = await openLinkedFile(token);
  await file.handle.close();
  shell.showItemInFolder(file.path);
}
