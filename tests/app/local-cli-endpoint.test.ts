import { chmod, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { socketPath } from "../../src/local-cli/endpoint";

it("rejects symlinked or group-accessible instance directories before reaching the socket", async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-cli-endpoint-"));
  try {
    const id = "a".repeat(32);
    const path = join(root, id);
    const other = join(root, "other");
    await mkdir(other, { mode: 0o700 });
    await symlink(other, path);
    await expect(socketPath(root, id)).rejects.toThrow("not private");
    await rm(path);
    await mkdir(path);
    await chmod(path, 0o710);
    await expect(socketPath(root, id)).rejects.toThrow("not private");
    await chmod(path, 0o700);
    await symlink(join(other, "s"), join(path, "s"));
    await expect(socketPath(root, id)).rejects.toThrow("not a socket");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
