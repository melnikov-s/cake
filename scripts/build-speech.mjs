/* global process, console */
import { spawn } from "node:child_process";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { forwardSwiftBuildDiagnostics } from "./swift-build-diagnostics.mjs";
import { buildNativeBundle, swiftBuildIdentity } from "./native-build-cache.mjs";
import { nativeBuildMode } from "./native-build-mode.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = resolve(process.argv[2] ?? join(root, "out", "main", "native"));
const packagePath = join(root, "native", "speech");
const manifests = ["phonon-manifest.json", "phonon-voices.json", "pocket-tts-manifest.json"];
const manifestPath = (name) => join(root, "src", "services", "speech", name);
const run = (command, args) =>
  new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { stdio: ["inherit", "inherit", "pipe"] });
    forwardSwiftBuildDiagnostics(child.stderr, process.stderr);
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolveRun()
        : reject(new Error(`${command} failed (${code}) while building local speech`)),
    );
  });

if (nativeBuildMode() === "slim") {
  await rm(output, { recursive: true, force: true });
  console.log("[cake] Slim build: skipping native speech");
} else if (process.platform === "darwin" && process.arch === "arm64") {
  await buildNativeBundle({
    product: "cake-speech",
    output,
    inputs: [
      join(packagePath, "Sources"),
      join(packagePath, "Package.swift"),
      join(packagePath, "Package.resolved"),
      join(packagePath, "Phonon-NOTICE.txt"),
      ...manifests.map(manifestPath),
      fileURLToPath(import.meta.url),
      join(root, "scripts", "native-build-cache.mjs"),
      join(root, "scripts", "swift-build-diagnostics.mjs"),
    ],
    buildIdentity: await swiftBuildIdentity(),
    force: process.env.CAKE_NATIVE_REBUILD === "1",
    build: async (output, scratch) => {
      await run("xcrun", [
        "swift",
        "build",
        "--package-path",
        packagePath,
        "--scratch-path",
        scratch,
        "-c",
        "release",
        "--product",
        "cake-speech",
        "--force-resolved-versions",
        "--no-color-diagnostics",
      ]);
      const release = join(scratch, "release");
      await mkdir(output, { recursive: true });
      await cp(join(release, "cake-speech"), join(output, "cake-speech"));
      await run("/usr/bin/strip", ["-x", join(output, "cake-speech")]);
      for (const entry of await readdir(release)) {
        if (entry.endsWith(".bundle"))
          await cp(join(release, entry), join(output, entry), { recursive: true });
      }
      for (const name of manifests) await cp(manifestPath(name), join(output, name));
      const fluid = join(scratch, "checkouts", "FluidAudio");
      const notices = join(output, "SpeechThirdPartyLicenses");
      await rm(notices, { recursive: true, force: true });
      await mkdir(notices, { recursive: true });
      await cp(join(fluid, "LICENSE"), join(notices, "FluidAudio-LICENSE.txt"));
      await cp(join(fluid, "ThirdPartyLicenses"), join(notices, "ThirdPartyLicenses"), {
        recursive: true,
      });
      await cp(join(packagePath, "Phonon-NOTICE.txt"), join(notices, "Phonon-NOTICE.txt"));
    },
  });
  console.log("[cake] Bundled FluidAudio/Core ML streaming Phonon and Pocket TTS engine");
} else {
  for (const file of ["cake-speech", ...manifests, "SpeechThirdPartyLicenses"])
    await rm(join(output, file), { recursive: true, force: true });
}
