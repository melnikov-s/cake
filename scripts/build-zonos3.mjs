/* global process, console */
import { spawn } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildNativeBundle, swiftBuildIdentity } from "./native-build-cache.mjs";
import { nativeBuildMode } from "./native-build-mode.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(process.argv[2] ?? join(root, "out", "main", "native"));

const repository = "https://github.com/Zyphra/ZONOS3-Mini.git";
const revision = "9d9dfaae33f8b8303f22966e7b047fb976f261b2";
const deploymentTarget = "14.0";
const voice = "Savannah_en-American_F_1";

const run = (command, args, cwd) =>
  new Promise((resolveRun, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: "inherit",
      env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: deploymentTarget },
    });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolveRun()
        : reject(new Error(`${command} failed (${code}) while building ZONOS3`)),
    );
  });
const has = (command) =>
  new Promise((resolveHas) => {
    const child = spawn(command, ["--version"], { stdio: "ignore" });
    child.once("error", () => resolveHas(false));
    child.once("close", (code) => resolveHas(code === 0));
  });

if (nativeBuildMode() === "slim") {
  console.log("[cake] Slim build: skipping ZONOS3");
} else if (process.platform !== "darwin" || process.arch !== "arm64") {
  await rm(join(output, "zonos3"), { recursive: true, force: true });
} else if (!(await has("cmake")) || !(await has("cargo"))) {
  await rm(join(output, "zonos3"), { recursive: true, force: true });
  console.warn(
    "[cake] WARNING: this build has no ZONOS3 voice. Install CMake and Rust, then build again.",
  );
} else {
  await buildNativeBundle({
    product: "zonos3-server",
    output,
    inputs: [fileURLToPath(import.meta.url)],
    buildIdentity: await swiftBuildIdentity(),
    force: process.env.CAKE_NATIVE_REBUILD === "1",
    build: async (bundle, scratch) => {
      const source = join(scratch, "source");
      await rm(source, { recursive: true, force: true });
      await mkdir(source, { recursive: true });
      await run("git", ["init", "--quiet"], source);
      await run("git", ["fetch", "--quiet", "--depth", "1", repository, revision], source);
      await run("git", ["checkout", "--quiet", "FETCH_HEAD"], source);
      await run(
        "git",
        [
          "submodule",
          "update",
          "--init",
          "--depth",
          "1",
          "servers/ggml/ggml",
          "third_party/zyphra-textnorm",
        ],
        source,
      );
      const server = join(source, "servers", "ggml");
      const build = join(scratch, "build");
      // The server holds 1.6 GB and would outlive a Cake that crashed. Cake keeps its standard input
      // open, so the end of that input means that Cake is gone.
      const main = join(server, "src", "server", "main.cpp");
      const text = await readFile(main, "utf8");
      const entry = "int main(int argc, char ** argv) {\n";
      if (text.split(entry).length !== 2) throw new Error("ZONOS3's main function has changed.");
      await writeFile(
        main,
        text.replace(
          entry,
          `#include <thread>\n#include <unistd.h>\n${entry}    std::thread([] { char c; while (read(0, &c, 1) > 0) {} _exit(0); }).detach();\n`,
        ),
      );
      await run("cmake", [
        "-S",
        server,
        "-B",
        build,
        "-DCMAKE_BUILD_TYPE=Release",
        "-DBUILD_SHARED_LIBS=OFF",
        // Run on every Apple Silicon Mac, not only on the one that builds.
        "-DGGML_NATIVE=OFF",
        `-DCMAKE_OSX_DEPLOYMENT_TARGET=${deploymentTarget}`,
      ]);
      await run("cmake", [
        "--build",
        build,
        "--target",
        "zonos3-server",
        "--parallel",
        String(availableParallelism()),
      ]);
      const target = join(bundle, "zonos3");
      const voices = join(target, "voices", "English");
      const licenses = join(target, "licenses");
      await mkdir(voices, { recursive: true });
      await mkdir(licenses, { recursive: true });
      await cp(join(build, "zonos3-server"), join(target, "zonos3-server"));
      await run("/usr/bin/strip", ["-x", join(target, "zonos3-server")]);
      for (const suffix of [".mp3", ".codes.npy", ".embedding.npy"])
        await cp(
          join(source, "assets", "default_voices", "English", voice + suffix),
          join(voices, voice + suffix),
        );
      await cp(
        join(source, "assets", "laci_heads", "zonos3_mini_heads.json"),
        join(target, "zonos3_mini_heads.json"),
      );
      await cp(join(source, "LICENSE"), join(licenses, "ZONOS3-LICENSE.txt"));
      await cp(join(source, "NOTICE"), join(licenses, "ZONOS3-NOTICE.txt"));
      await cp(join(source, "third_party", "licenses"), join(licenses, "third_party"), {
        recursive: true,
      });
      await cp(join(server, "ggml", "LICENSE"), join(licenses, "ggml-LICENSE.txt"));
      const textnorm = join(source, "third_party", "zyphra-textnorm");
      await cp(join(textnorm, "LICENSE"), join(licenses, "zyphra-textnorm-LICENSE.txt"));
      await cp(join(textnorm, "NOTICE"), join(licenses, "zyphra-textnorm-NOTICE.txt"));
      await cp(join(textnorm, "licenses"), join(licenses, "zyphra-textnorm"), { recursive: true });
      const vendor = join(server, "vendor");
      await cp(join(vendor, "lmdb", "LICENSE"), join(licenses, "lmdb-LICENSE.txt"));
      await cp(
        join(vendor, "json-schema-validator", "LICENSE"),
        join(licenses, "json-schema-validator-LICENSE.txt"),
      );
      // These headers carry their own copyright and license text.
      for (const header of ["httplib.h", "json.hpp", "pocketfft_hdronly.hpp"]) {
        const text = await readFile(join(vendor, header), "utf8");
        await writeFile(join(licenses, `${header}-NOTICE.txt`), text.slice(0, 3_000));
      }
      // The sources and build tree take over 1 GB, and a change of revision needs new ones anyway.
      await rm(scratch, { recursive: true, force: true });
    },
  });
  console.log("[cake] Bundled the ZONOS3-Mini speech server");
}
