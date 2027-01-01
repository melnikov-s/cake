import { Effect, Schema } from "effect";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import { parsePageAddress } from "../contracts/application/page-address";

class BrowserAssetsError extends Schema.TaggedError<BrowserAssetsError>()("BrowserAssetsError", {
  message: Schema.String,
}) {}

const contentTypes = new Map([
  ["html", "text/html; charset=utf-8"],
  ["js", "text/javascript; charset=utf-8"],
  ["mjs", "text/javascript; charset=utf-8"],
  ["css", "text/css; charset=utf-8"],
  ["woff", "font/woff"],
  ["woff2", "font/woff2"],
  ["ttf", "font/ttf"],
  ["bcmap", "application/octet-stream"],
  ["pfb", "application/octet-stream"],
  ["png", "image/png"],
  ["svg", "image/svg+xml"],
  ["webmanifest", "application/manifest+json"],
]);

/** What a phone loads to add Cake to its Home Screen, and nothing else at the build's root. */
const homeScreenRoutes = new Set([
  "/manifest.webmanifest",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
]);

/** Safari and Android ask for these without a session, also from the sign-in page. They hold only
 * Cake's name and icon. Exact routes: everything else needs sign-in. */
export const isPublicBrowserAsset = (method: string | undefined, url: string | undefined) =>
  (method === "GET" || method === "HEAD") && url !== undefined && homeScreenRoutes.has(url);

export interface BrowserAsset {
  readonly body: Uint8Array;
  readonly contentType: string;
}

/** Immutable, bounded build inventory. Requests never read a caller-selected filesystem path.
 * Only the entry, the Home Screen files and emitted assets are served;
 * source maps and arbitrary files are excluded.
 */
export const loadBrowserAssets = Effect.fn("BrowserAssets.load")(function* (directory: string) {
  return yield* Effect.tryPromise({
    try: async () => {
      const root = await realpath(directory);
      const assets = new Map<string, BrowserAsset>();
      let total = 0;
      const add = async (route: string, path: string) => {
        const resolved = await realpath(path);
        const inside = relative(root, resolved);
        if (inside.startsWith("..") || isAbsolute(inside))
          throw new Error("Browser asset escapes its build directory");
        const extension = path.split(".").at(-1) ?? "";
        const contentType = contentTypes.get(extension);
        if (!contentType) return;
        const info = await stat(resolved);
        total += info.size;
        if (
          !info.isFile() ||
          info.size > 32 * 1024 * 1024 ||
          total > 128 * 1024 * 1024 ||
          assets.size >= 2048
        )
          throw new Error("Browser build exceeds asset limits");
        const body = await readFile(resolved);
        assets.set(route, { body, contentType });
      };
      await add("/", join(root, "index.html"));
      for (const entry of await readdir(root, { withFileTypes: true }))
        if (entry.isFile() && homeScreenRoutes.has(`/${entry.name}`))
          await add(`/${entry.name}`, join(root, entry.name));
      for (const entry of await readdir(join(root, "assets"), { withFileTypes: true })) {
        if (!entry.isFile() || !/^[a-zA-Z0-9_.-]+$/.test(entry.name)) continue;
        await add(`/assets/${entry.name}`, join(root, "assets", entry.name));
      }
      return assets;
    },
    catch: (error) =>
      new BrowserAssetsError({ message: `Cannot load browser build: ${String(error)}` }),
  });
});

/** Exact emitted routes, and the entry for a well-formed page address, which the page itself reads.
 * No decoding, normalization, directory fallback or catch-all. */
export function browserAssetAt(assets: ReadonlyMap<string, BrowserAsset>, url: string) {
  return assets.get(url) ?? (parsePageAddress(url) ? assets.get("/") : undefined);
}

/** pdf.js asks for these by a fixed name: see scripts/vite-pdf-decoders.ts. */
const unhashedAsset = /_nowasm_fallback\.js$/;

/** For addresses that contain a hash of the content, so a browser never has to ask for them again.
 * `private` keeps them out of shared caches, which know nothing about the sign-in. */
export const immutableCaching = "private, max-age=31536000, immutable";
export const browserAssetCaching = (url: string) =>
  url.startsWith("/assets/") && !unhashedAsset.test(url) ? immutableCaching : undefined;

const compressible =
  /^text\/|^font\/(?:ttf|otf)|^image\/svg|^application\/(?:manifest|json|wasm|octet-stream)/;
type Encoding = "br" | "gzip";
const encoders = {
  br: (body: Uint8Array) =>
    promisify(brotliCompress)(body, {
      // Higher levels cost far more time than they save on a phone.
      params: { [constants.BROTLI_PARAM_QUALITY]: 6 },
    }),
  gzip: (body: Uint8Array) => promisify(gzip)(body),
};
/** By the bytes themselves, which are never changed. */
const encoded = new WeakMap<Uint8Array, Partial<Record<Encoding, Promise<Uint8Array>>>>();

/** Neither Tailscale nor most proxies compress, and the app is several megabytes of text. Each
 * asset is compressed once, when it is first asked for. */
export async function encodeBrowserAsset(
  asset: BrowserAsset,
  acceptEncoding: string | string[] | undefined,
): Promise<{ readonly body: Uint8Array; readonly encoding?: Encoding }> {
  const accepted = String(acceptEncoding ?? "")
    .split(",")
    .map((item) => item.replaceAll(/\s/g, "").toLowerCase())
    .filter((item) => !/;q=0(?:\.0*)?$/.test(item))
    .map((item) => item.split(";")[0]);
  const encoding = (["br", "gzip"] as const).find((name) => accepted.includes(name));
  if (!encoding || asset.body.byteLength < 1024 || !compressible.test(asset.contentType))
    return { body: asset.body };
  const bodies = encoded.get(asset.body) ?? {};
  encoded.set(asset.body, bodies);
  return { body: await (bodies[encoding] ??= encoders[encoding](asset.body)), encoding };
}
