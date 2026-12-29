import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll } from "vitest";
import { serverBuildOptions } from "../../../scripts/build-server.mjs";

/**
 * Bundles a backend from this folder once for all tests of a file, with the production bundler's
 * options. The tests only read the bundle: each starts it with a home of its own.
 */
export function backendBundle(name: string) {
  let directory = "";
  const path = () => join(directory, `${name}.mjs`);
  beforeAll(async () => {
    // Inside the checkout, where the bundle finds the installed packages.
    directory = await mkdtemp(join(process.cwd(), ".headless-node-test-"));
    await build({
      ...serverBuildOptions,
      entryPoints: [`tests/integration/fixtures/${name}.ts`],
      outfile: path(),
    });
  });
  afterAll(() => rm(directory, { recursive: true, force: true }));
  return path;
}
