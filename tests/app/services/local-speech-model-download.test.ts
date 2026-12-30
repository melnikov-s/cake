import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installLocalSpeech,
  localSpeechBytes,
  localSpeechInstalled,
  localSpeechModelDirectory,
  removeLocalSpeech,
  supportedLocalSpeech,
} from "../../../src/services/speech/local-speech-model";

const fixture = vi.hoisted(() => {
  const content = "fixture weights\n";
  const manifest = async (engine: string, paths: string[]) => {
    const { createHash: hash } = await import("node:crypto");
    return {
      default: {
        name: engine,
        license: "fixture",
        voice: "fixture",
        repository: `fixture/${engine}`,
        revision: "pinned-revision",
        remoteDirectory: "remote/english",
        modelDirectory: "local/english",
        files: paths.map((path) => ({
          path,
          bytes: Buffer.byteLength(content),
          sha256: hash("sha256").update(content).digest("hex"),
        })),
      },
    };
  };
  return { content, manifest };
});
vi.mock("../../../src/services/speech/phonon-manifest.json", () =>
  fixture.manifest("phonon", [
    "LICENSE",
    "pocket_state.mlmodelc/weights/weight.bin",
    "constants_bin/tokenizer.model",
    "voices/en_us_Everly.safetensors",
  ]),
);
vi.mock("../../../src/services/speech/pocket-tts-manifest.json", () =>
  fixture.manifest("pocket-tts", ["flowlm_step.mlmodelc/weights/weight.bin"]),
);

let root: string;
let model: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cake-local-speech-download-"));
  model = localSpeechModelDirectory(root, "phonon");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const goodFetch: typeof fetch = async () => new Response(fixture.content);
const install = (
  options: Partial<Parameters<typeof installLocalSpeech>[2]> = {},
  engine: "phonon" | "pocket-tts" = "phonon",
) =>
  installLocalSpeech(root, engine, {
    signal: new AbortController().signal,
    progress: () => {},
    load: async () => {},
    fetchFile: goodFetch,
    ...options,
  });

describe("local speech engines", () => {
  it.each([
    { host: ["darwin", "arm64", "25.3.0"], engine: "phonon" },
    { host: ["darwin", "arm64", "24.0.0"], engine: "phonon" },
    { host: ["darwin", "arm64", "23.6.0"], engine: "pocket-tts" },
    { host: ["darwin", "arm64", "22.6.0"], engine: undefined },
    { host: ["darwin", "x64", "25.3.0"], engine: undefined },
    { host: ["linux", "arm64", "25.3.0"], engine: undefined },
    { host: ["darwin", "arm64", "unknown"], engine: undefined },
  ] as const)("$host speaks with $engine", ({ host: [platform, arch, release], engine }) => {
    expect(supportedLocalSpeech(platform, arch, release)).toBe(engine);
  });

  it.each([
    ["pocket-tts", "1afaf7215be98813c88eb8d63436ad6c45c04d672569a7b07a368d87f6a915b7"],
    ["phonon", "1c078d5a3676b4e25c9f3b0696a917eea0fc20b66e59bceb26c82d717dac167a"],
  ])("still recognizes %s installations from earlier versions of Cake", async (engine, marker) => {
    // Existing models carry this marker. A manifest edit would make them all count as missing.
    const { default: manifest } = await vi.importActual<{ default: unknown }>(
      `../../../src/services/speech/${engine}-manifest.json`,
    );
    expect(createHash("sha256").update(JSON.stringify(manifest)).digest("hex")).toBe(marker);
  });
});

describe("local speech model installation", () => {
  it("downloads only pinned data, reports progress, and marks the model only after it loads", async () => {
    const fetchFile = vi.fn<typeof fetch>(async (url) => {
      expect(String(url)).toContain(
        "https://huggingface.co/fixture/phonon/resolve/pinned-revision/remote/english/",
      );
      return new Response(fixture.content);
    });
    const progress = vi.fn();
    const load = vi.fn(async (directory: string) => {
      expect(directory).toBe(model);
      expect(await readFile(join(directory, "local/english/LICENSE"), "utf8")).toBe(
        fixture.content,
      );
      expect(await localSpeechInstalled(root, "phonon")).toBe(false);
    });
    await install({ fetchFile, progress, load });
    expect(fetchFile).toHaveBeenCalledTimes(4);
    expect(load).toHaveBeenCalledTimes(1);
    expect(await localSpeechInstalled(root, "phonon")).toBe(true);
    expect(await readFile(join(model, "ATTRIBUTION.txt"), "utf8")).toContain("Apache License 2.0");
    expect(progress).toHaveBeenLastCalledWith(localSpeechBytes("phonon"));
    expect(await readdir(join(root, "phonon"))).toEqual(["model"]);
  });

  it.each([
    { label: "same-size corrupt bytes", response: () => new Response("invalid weights\n") },
    { label: "truncated bytes", response: () => new Response("short") },
    { label: "oversized bytes", response: () => new Response(fixture.content.repeat(2)) },
    { label: "HTTP failure", response: () => new Response("error", { status: 503 }) },
  ])(
    "rejects $label without loading it, and leaves the other voice alone",
    async ({ response }) => {
      await install({}, "pocket-tts");
      const load = vi.fn(async () => {});
      await expect(install({ load, fetchFile: async () => response() })).rejects.toThrow("Phonon");
      expect(load).not.toHaveBeenCalled();
      expect(await localSpeechInstalled(root, "phonon")).toBe(false);
      expect(await localSpeechInstalled(root, "pocket-tts")).toBe(true);
      expect(await readdir(join(root, "phonon"))).toEqual([]);
      await install();
      expect(await localSpeechInstalled(root, "phonon")).toBe(true);
    },
  );

  it("removes a downloaded model that does not load", async () => {
    await expect(
      install({ load: () => Promise.reject(new Error("Core ML refused it")) }),
    ).rejects.toThrow("Core ML refused it");
    expect(await localSpeechInstalled(root, "phonon")).toBe(false);
    expect(await readdir(join(root, "phonon"))).toEqual([]);
  });

  it("cancels during a download and removes all staging data", async () => {
    const controller = new AbortController();
    let count = 0;
    const fetchFile: typeof fetch = async () => {
      if (++count === 2) controller.abort();
      return new Response(fixture.content);
    };
    await expect(install({ signal: controller.signal, fetchFile })).rejects.toThrow();
    expect(count).toBe(2);
    expect(await readdir(join(root, "phonon"))).toEqual([]);
  });

  it("detects missing/truncated installed assets without accessing the network", async () => {
    expect(await localSpeechInstalled(root, "phonon")).toBe(false);
    await install();
    expect(await localSpeechInstalled(root, "phonon")).toBe(true);
    await writeFile(join(model, "local/english/LICENSE"), "truncated");
    expect(await localSpeechInstalled(root, "phonon")).toBe(false);
    await install();
    await rm(join(model, "installation.sha256"));
    expect(await localSpeechInstalled(root, "phonon")).toBe(false);
  });

  it("removes only one engine's model data, preserving settings and the other engine", async () => {
    await install();
    await install({}, "pocket-tts");
    await mkdir(join(root, "pocket-tts"), { recursive: true });
    await writeFile(join(root, "pocket-tts", "settings.json"), "private settings");
    await removeLocalSpeech(root, "pocket-tts");
    expect(await localSpeechInstalled(root, "pocket-tts")).toBe(false);
    expect(await localSpeechInstalled(root, "phonon")).toBe(true);
    expect(await readdir(join(root, "pocket-tts"))).toEqual(["settings.json"]);
  });
});
