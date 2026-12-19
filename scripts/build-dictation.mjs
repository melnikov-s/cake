/* global process, console, fetch */
import { Buffer } from "node:buffer";
import { promisify } from "node:util";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildNativeBundle, swiftBuildIdentity } from "./native-build-cache.mjs";
import { nativeBuildMode } from "./native-build-mode.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(process.argv[2] ?? join(root, "out", "main", "native"));
const packagePath = join(root, "native", "dictation");

// Other platforms can still build Cake; Dictation reports its platform requirement.
if (nativeBuildMode() === "slim") {
  await rm(output, { recursive: true, force: true });
  console.log("[cake] Slim build: skipping native dictation");
} else if (process.platform === "darwin" && process.arch === "arm64") {
  await buildNativeBundle({
    product: "cake-dictation",
    output,
    inputs: [
      join(packagePath, "Sources"),
      join(packagePath, "Package.swift"),
      join(packagePath, "Package.resolved"),
      join(packagePath, "vad-manifest.json"),
      join(packagePath, "Silero-VAD-LICENSE.txt"),
      join(packagePath, "speaker-manifest.json"),
      join(packagePath, "convert-separator.py"),
      join(packagePath, "Separator-NOTICE.txt"),
      fileURLToPath(import.meta.url),
      join(root, "scripts", "native-build-cache.mjs"),
    ],
    buildIdentity: await swiftBuildIdentity(),
    force: process.env.CAKE_NATIVE_REBUILD === "1",
    build: async (output, scratch) => {
      await new Promise((resolveBuild, reject) => {
        const child = spawn(
          "xcrun",
          [
            "swift",
            "build",
            "--package-path",
            packagePath,
            "--scratch-path",
            scratch,
            "-c",
            "release",
            "--product",
            "cake-dictation",
            "--force-resolved-versions",
            "--no-color-diagnostics",
          ],
          { stdio: "inherit" },
        );
        child.once("error", reject);
        child.once("close", (code) =>
          code === 0
            ? resolveBuild()
            : reject(
                new Error(
                  "Could not compile Cake's native dictation helper. Building from source requires Swift 6.2+; installed Cake users do not need developer tools.",
                ),
              ),
        );
      });
      const release = join(scratch, "release");
      const binary = join(release, "cake-dictation");
      await stat(binary);
      await mkdir(output, { recursive: true });
      await cp(binary, join(output, "cake-dictation"));
      for (const entry of await readdir(release)) {
        if (entry.endsWith(".bundle"))
          await cp(join(release, entry), join(output, entry), { recursive: true });
      }
      const fluid = join(scratch, "checkouts", "FluidAudio");
      await cp(join(fluid, "LICENSE"), join(output, "FluidAudio-LICENSE.txt"));
      await cp(join(fluid, "ThirdPartyLicenses"), join(output, "ThirdPartyLicenses"), {
        recursive: true,
      });
      // Ship the detectors with Cake. Recognition never fetches model data at runtime.
      for (const [kind, destination] of [
        ["vad", output],
        ["speaker", join(output, "speaker")],
      ]) {
        const manifest = JSON.parse(
          await readFile(join(packagePath, `${kind}-manifest.json`), "utf8"),
        );
        const cache = join(scratch, `cake-${kind}`);
        await Promise.all(
          manifest.files.map(async (file) => {
            const cached = join(cache, file.path);
            let bytes;
            try {
              bytes = await readFile(cached);
            } catch (error) {
              if (error.code !== "ENOENT") throw error;
            }
            const valid = (value) =>
              value?.length === file.bytes &&
              createHash("sha256").update(value).digest("hex") === file.sha256;
            if (!valid(bytes)) {
              const response = await fetch(
                `https://huggingface.co/${manifest.repository}/resolve/${manifest.revision}/${file.path}`,
              );
              if (!response.ok)
                throw new Error(`${kind} model download failed: HTTP ${response.status}`);
              bytes = Buffer.from(await response.arrayBuffer());
              if (!valid(bytes)) throw new Error(`${kind} model checksum mismatch: ${file.path}`);
              await mkdir(dirname(cached), { recursive: true });
              await writeFile(cached, bytes);
            }
            await mkdir(dirname(join(destination, file.path)), { recursive: true });
            await writeFile(join(destination, file.path), bytes);
          }),
        );
      }
      await cp(join(packagePath, "Silero-VAD-LICENSE.txt"), join(output, "Silero-VAD-LICENSE.txt"));
      // Conversion verifies the pinned checkpoint before deserialization. Python and the
      // original weights are build inputs only, never packaged or run on the user's Mac.
      const weights = join(scratch, "convtasnet.bin");
      const response = await fetch(
        "https://huggingface.co/JorisCos/ConvTasNet_Libri2Mix_sepclean_16k/resolve/e1ef95ab7a037950f3a606b9a56760cf94701d3d/pytorch_model.bin",
      );
      if (!response.ok) throw new Error(`Separator download failed: HTTP ${response.status}`);
      await writeFile(weights, Buffer.from(await response.arrayBuffer()));
      const speaker = join(output, "speaker");
      await promisify(execFile)("uv", [
        "run",
        "--no-project",
        // --no-project still reads private package indexes from the user's uv.toml.
        "--no-config",
        "--script",
        join(packagePath, "convert-separator.py"),
        weights,
        join(speaker, "separator.mlmodelc"),
      ]);
      await cp(join(packagePath, "Separator-NOTICE.txt"), join(speaker, "Separator-NOTICE.txt"));
    },
  });
  console.log("[cake] Bundled Swift/Core ML dictation helper and local speech/speaker detectors");
} else {
  await rm(output, { recursive: true, force: true });
}
