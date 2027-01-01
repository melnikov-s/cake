import { randomBytes } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import { linkedFilesPath } from "../../contracts/filesystem/linked-file-address";

interface LinkedFile {
  /** Canonical. */
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
  /** Only media may be shown by a browser. Everything else is a download. */
  readonly mimeType?: string;
}

const MAX_LINKED_FILES = 256;
const CHUNK_BYTES = 256 * 1_024;

// One process-local authority for the desktop's protocol, the network listener and the default
// app. Each reaches only files that a link already opened under the chat's own access rules.
const files = new Map<string, LinkedFile>();

/** Call only for a file that the chat may read. The newest links stay usable. */
export function publishLinkedFile(
  path: string,
  metadata: Pick<BigIntStats, "dev" | "ino">,
  mimeType?: string,
): string {
  const token = randomBytes(32).toString("hex");
  const { dev, ino } = metadata;
  files.set(token, { path, dev, ino, ...(mimeType ? { mimeType } : null) });
  if (files.size > MAX_LINKED_FILES) files.delete(files.keys().next().value!);
  return token;
}

class LinkedFileGone extends Error {
  constructor() {
    super("The file was moved, replaced or deleted. Open its link again.");
  }
}

/** Opens exactly the file the link led to, never what was put in its place since. */
export async function openLinkedFile(token: string) {
  const file = files.get(token);
  if (!file) throw new LinkedFileGone();
  const handle = await open(
    file.path,
    constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
  ).catch(() => {
    throw new LinkedFileGone();
  });
  try {
    const metadata = await handle.stat({ bigint: true });
    if (metadata.dev !== file.dev || metadata.ino !== file.ino) throw new LinkedFileGone();
    return { ...file, handle, metadata };
  } catch (cause) {
    await handle.close();
    throw cause;
  }
}

/** One range, as players send it. Anything else gets the whole file, which HTTP allows. */
function requestedRange(header: string | null | undefined, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!match || (!match[1] && !match[2])) return undefined;
  const last = size - 1;
  const [start, end] = match[1]
    ? [Number(match[1]), match[2] ? Math.min(Number(match[2]), last) : last]
    : [Math.max(0, size - Number(match[2])), last];
  return start > end ? ("unsatisfiable" as const) : { start, end };
}

function fileStream(handle: FileHandle, start: number, end: number, allowed: () => boolean) {
  let position = start;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          if (!allowed()) throw new Error("Access ended");
          const buffer = new Uint8Array(Math.min(CHUNK_BYTES, end - position + 1));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
          if (bytesRead === 0) throw new Error("The file became shorter");
          position += bytesRead;
          controller.enqueue(buffer.subarray(0, bytesRead));
          if (position <= end) return;
          await handle.close();
          controller.close();
        } catch (cause) {
          await handle.close();
          throw cause;
        }
      },
      cancel: () => handle.close(),
    },
    { highWaterMark: 1 },
  );
}

const attachment = (path: string) => {
  const name = encodeURIComponent(basename(path)).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename*=UTF-8''${name}`;
};

/** Streams a linked file, or the part a player asks for. `allowed` is checked before every read. */
export async function serveLinkedFile(
  address: string,
  request: { readonly method?: string | undefined; readonly range?: string | null | undefined },
  allowed: () => boolean = () => true,
): Promise<{
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body?: ReadableStream<Uint8Array>;
}> {
  const match = new RegExp(`^${linkedFilesPath}([0-9a-f]{64})(\\?download)?$`).exec(address);
  const file = match ? await openLinkedFile(match[1]!).catch(() => undefined) : undefined;
  if (!match || !file?.metadata.isFile()) {
    await file?.handle.close();
    return { status: 404, headers: {} };
  }
  const { handle, mimeType } = file;
  const size = Number(file.metadata.size);
  const base = {
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Type": mimeType ?? "application/octet-stream",
    ...(match[2] || !mimeType ? { "Content-Disposition": attachment(file.path) } : null),
  };
  const range = requestedRange(request.range, size);
  if (range === "unsatisfiable") {
    await handle.close();
    return { status: 416, headers: { ...base, "Content-Range": `bytes */${size}` } };
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  const headers = {
    ...base,
    "Content-Length": String(end - start + 1),
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : null),
  };
  const status = range ? 206 : 200;
  if (request.method === "HEAD" || end < start) {
    await handle.close();
    return { status, headers };
  }
  return { status, headers, body: fileStream(handle, start, end, allowed) };
}
