import { existsSync } from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

/** Pi's own files. Sharing them means a refresh in Pi's CLI or in Cake serves both. */
export const piModelFiles = (agentDirectory: string) => ({
  authPath: join(agentDirectory, "auth.json"),
  modelsPath: join(agentDirectory, "models.json"),
  modelsStorePath: join(agentDirectory, "models-store.json"),
});

/** Every Cake model runtime reads the same credentials, configuration and downloaded catalog. */
export async function createPiModelRuntime(agentDirectory: string): Promise<ModelRuntime> {
  const files = piModelFiles(agentDirectory);
  // Cake used to download models into its own file. Hand that to Pi when Pi has none, so a
  // session using a recently released model still opens before the next refresh, or offline.
  // It is only a cache: when it is absent or cannot be moved, the next refresh rebuilds it.
  if (!existsSync(files.modelsStorePath))
    await rename(join(agentDirectory, "models-cache.json"), files.modelsStorePath).catch(
      () => undefined,
    );
  return ModelRuntime.create(files);
}
