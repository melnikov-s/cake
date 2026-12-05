import { lstat, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";

export const instanceIdPattern = /^[0-9a-f]{32}$/;

export function hasCode(cause: unknown, code: string) {
  return cause instanceof Error && "code" in cause && cause.code === code;
}

async function assertPrivateDirectory(path: string, uid: number) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o777) !== 0o700)
    throw new Error("Cake CLI directory is not private and owned by the current OS user.");
}

function uidForLocalCli() {
  const uid = process.getuid?.();
  if (
    uid === undefined ||
    process.geteuid?.() !== uid ||
    process.getgid?.() !== process.getegid?.()
  )
    throw new Error(
      "Cake CLI requires a POSIX user process without elevated effective credentials.",
    );
  return uid;
}

/** /tmp is independent of the shell, app profile and launch mode. Only the UID can
 * traverse the socket directory, including on systems that ignore socket inode modes. */
export async function discoveryDirectory(create = false) {
  const uid = uidForLocalCli();
  const temporary = await realpath("/tmp");
  const stat = await lstat(temporary);
  if (!stat.isDirectory() || stat.uid !== 0 || (stat.mode & 0o1000) === 0)
    throw new Error("System temporary directory is not a trusted sticky directory.");
  const directory = join(temporary, `cake-cli-${uid}`);
  if (create)
    await mkdir(directory, { mode: 0o700 }).catch((cause: unknown) => {
      if (!hasCode(cause, "EEXIST")) throw cause;
    });
  await assertPrivateDirectory(directory, uid);
  return directory;
}

export async function socketPath(directory: string, id: string) {
  if (!instanceIdPattern.test(id)) throw new Error("Invalid Cake instance ID.");
  const instance = join(directory, id);
  const uid = uidForLocalCli();
  await assertPrivateDirectory(instance, uid);
  const endpoint = join(instance, "s");
  const stat = await lstat(endpoint);
  if (!stat.isSocket() || stat.uid !== uid)
    throw new Error("Cake CLI endpoint is not a socket owned by the current OS user.");
  return endpoint;
}
