import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect, Layer, Schema } from "effect";
import { WidgetBrowserOutput } from "../../contracts/widgets/widget-browser-output";
import { InlineWidgetError } from "../../contracts/widgets/inline-widgets-errors";
import { countDiskWrite } from "../diagnostics/disk-write-ledger";
import { WidgetBrowserOutputs } from "./WidgetBrowserOutputs";
import { widgetTokenPlaceholder } from "./inline-widget-frame-document";
import { findSavedRuntime } from "./inline-widget-runtime";
import type { CompiledInlineWidgetDocument } from "./inline-widget-service";
import { widgetSdkVersion } from "./widget-sdk";

const maxBuildBytes = 96 * 1024 * 1024;
const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const AssetMetadata = Schema.Struct({
  path: Schema.String.check(
    Schema.isMaxLength(4096),
    Schema.isPattern(/^assets\/[0-9]+\/[^\\?#:]+$/),
    Schema.makeFilter((value) =>
      value.split("/").every((part) => part !== "" && part !== "." && part !== "..") &&
      Array.from(value).every((character) => {
        const code = character.codePointAt(0) ?? 0;
        return code > 31 && code !== 127;
      })
        ? undefined
        : "Asset paths must be canonical relative paths",
    ),
  ),
  contentType: Schema.String.check(Schema.isMaxLength(128)),
  digest: WidgetBrowserOutput.fields.digest,
});
/** The documents of version 1 have Cake's script of that time inside, later ones have none. */
const MANIFEST_VERSION = 2;
const Manifest = Schema.Struct({
  version: Schema.Literals([1, MANIFEST_VERSION]),
  capability: Schema.optionalKey(Schema.Literals(["display", "artifact", "request"])),
  documentDigest: WidgetBrowserOutput.fields.digest,
  assets: Schema.Array(AssetMetadata).check(Schema.isMaxLength(10_000)),
});
// These synchronous codecs run inside the filesystem adapter's typed tryPromise.
const decodeOutput = Schema.decodeUnknownSync(WidgetBrowserOutput);
const decodeManifest = Schema.decodeUnknownSync(Manifest);
const parseVersion = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ version: Schema.Int })),
);
const parseManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Manifest));
const error = (operation: string, cause: unknown) =>
  new InlineWidgetError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

/** Content-addressed, write-once browser files. Reopening never consults packages or compiler. */
export const makeWidgetBrowserOutputsLive = (root: string) =>
  Layer.succeed(
    WidgetBrowserOutputs,
    WidgetBrowserOutputs.of({
      retain: Effect.fn("WidgetBrowserOutputs.retain")((compiled: CompiledInlineWidgetDocument) =>
        Effect.tryPromise({
          try: async () => {
            const document = compiled.document.replaceAll(compiled.token, widgetTokenPlaceholder);
            const assets = compiled.assets ?? [];
            if (
              Buffer.byteLength(document) +
                assets.reduce((sum, item) => sum + item.data.byteLength, 0) >
              maxBuildBytes
            )
              throw new Error("Widget browser output exceeds 96 MiB");
            const manifest = decodeManifest({
              version: MANIFEST_VERSION,
              ...(compiled.capability && { capability: compiled.capability }),
              documentDigest: sha256(document),
              assets: assets.map(({ path, contentType, data }) => ({
                path,
                contentType,
                digest: sha256(data),
              })),
            });
            const serialized = JSON.stringify(manifest);
            const digest = sha256(serialized);
            await mkdir(root, { recursive: true, mode: 0o700 });
            const temporary = await mkdtemp(join(root, ".build-"));
            try {
              await writeFile(join(temporary, "document.html"), document);
              countDiskWrite(join(root, "document.html"), document);
              for (const asset of assets) {
                const target = join(temporary, asset.path);
                await mkdir(dirname(target), { recursive: true });
                await writeFile(target, asset.data);
                countDiskWrite(join(root, "assets"), asset.data);
              }
              await writeFile(join(temporary, "manifest.json"), serialized);
              await rename(temporary, join(root, digest)).catch(async (cause: unknown) => {
                const code = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }))(
                  cause,
                );
                if (code._tag !== "Some" || !["EEXIST", "ENOTEMPTY"].includes(code.value.code))
                  throw cause;
                // Existing immutable build is validated by open before use.
              });
            } finally {
              await rm(temporary, { recursive: true, force: true });
            }
            return { digest, sdk: widgetSdkVersion };
          },
          catch: (cause) => error("retain-browser-output", cause),
        }),
      ),
      open: Effect.fn("WidgetBrowserOutputs.open")((browser: WidgetBrowserOutput) =>
        Effect.tryPromise({
          try: async () => {
            const { digest } = decodeOutput(browser);
            const directory = join(root, digest);
            const serialized = await readFile(join(directory, "manifest.json"), "utf8");
            if (sha256(serialized) !== digest)
              throw new Error("Widget browser output manifest failed integrity verification");
            if (parseVersion(serialized).version > MANIFEST_VERSION)
              throw new Error(
                "This widget was saved by a newer version of Cake. Update Cake to open it.",
              );
            const manifest = parseManifest(serialized);
            const document = await readFile(join(directory, "document.html"));
            if (sha256(document) !== manifest.documentDigest)
              throw new Error("Widget browser document failed integrity verification");
            let bytes = document.byteLength;
            const assets = [];
            for (const asset of manifest.assets) {
              const data = await readFile(join(directory, asset.path));
              bytes += data.byteLength;
              if (bytes > maxBuildBytes || sha256(data) !== asset.digest)
                throw new Error("Widget browser resource failed integrity verification");
              assets.push({ path: asset.path, contentType: asset.contentType, data });
            }
            const token = randomUUID();
            const text = document.toString("utf8");
            const saved = manifest.version === 1 ? findSavedRuntime(text) : undefined;
            const capability = saved?.capability ?? manifest.capability;
            return {
              token,
              ...(capability && { capability }),
              document: (saved
                ? text.slice(0, saved.from) + text.slice(saved.to)
                : text
              ).replaceAll(widgetTokenPlaceholder, token),
              assets,
              output: {
                digest,
                document,
                ...(saved && { savedRuntime: { from: saved.from, to: saved.to } }),
              },
            };
          },
          catch: (cause) => error("open-browser-output", cause),
        }),
      ),
    }),
  );
