import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Pi searches files with fd, which a machine may not have. This one lists the searched directory. */
export async function installFd(bin: string) {
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "fd"),
    '#!/bin/sh\nwhile [ "$1" != "--base-directory" ]; do shift; done\nls "$2"\n',
    { mode: 0o755 },
  );
}
