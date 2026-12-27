import { createHash } from "node:crypto";
import { open, stat, type FileHandle } from "node:fs/promises";
import { Option, Schema, Stream } from "effect";
import { InternalInput } from "../../contracts/conversations/internal-input";
import { internalInputEntryType } from "./runtime/internal-input-projection";
import { recoveryInputEntryType } from "./runtime/restart-recovery";
import type { DialogueEntry } from "../integrations/dialogue";
import { textFromContent } from "./runtime/tool-projection";
import { toolPruneEntryType, toolPruneProvenanceEntryType } from "./runtime/tool-prune-provenance";

export interface HistoryPage {
  readonly title?: string;
  readonly entries: readonly DialogueEntry[];
  readonly first: boolean;
  readonly health: {
    readonly checkpoint: string;
    readonly fingerprint: string;
    readonly status: "verified" | "gap" | "unknown";
  };
}

const cursor = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    file: Schema.String,
    offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    turn: Schema.optionalKey(Schema.String),
    lastTime: Schema.optionalKey(Schema.Number),
    spoke: Schema.Boolean,
  }),
);
const record = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.String,
    id: Schema.NonEmptyString,
    name: Schema.optionalKey(Schema.String),
    customType: Schema.optionalKey(Schema.String),
    data: Schema.optionalKey(Schema.Unknown),
    message: Schema.optionalKey(
      Schema.Struct({
        role: Schema.String,
        content: Schema.optionalKey(Schema.Unknown),
        timestamp: Schema.optionalKey(Schema.Number),
        stopReason: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);
const origin = Schema.Struct({ timestamp: Schema.Number, origin: InternalInput });
const input = Schema.Struct({ timestamp: Schema.Number, turnId: Schema.String });

const readBytes = 64 * 1024;
const maxRecordBytes = 16 * 1024 * 1024;
const batchBytes = 256 * 1024;
const batchRecords = 128;

/** Split on bytes, not decoded characters. Never treat an unterminated append as durable. */
async function* records(file: FileHandle, offset: number, end: number) {
  let chunks: Buffer[] = [];
  let length = 0;
  while (offset < end) {
    const buffer = Buffer.allocUnsafe(Math.min(readBytes, end - offset));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    if (!bytesRead) return;
    offset += bytesRead;
    let start = 0;
    while (start < bytesRead) {
      const newline = buffer.subarray(0, bytesRead).indexOf(10, start);
      const stop = newline < 0 ? bytesRead : newline + 1;
      length += stop - start;
      if (length > maxRecordBytes) return;
      chunks.push(buffer.subarray(start, stop));
      start = stop;
      if (newline < 0) break;
      yield chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, length);
      length = 0;
      chunks = [];
    }
  }
}

const digest = (previous: string, line: Buffer) =>
  createHash("sha256").update(previous).update(line).digest("hex");

// A size/mtime match cannot certify a source: rewriting and restoring mtime changes ctime.
const identity = async (path: string) => {
  const info = await stat(path, { bigint: true });
  return { file: `${info.dev}:${info.ino}:${info.ctimeNs}:${info.size}`, size: Number(info.size) };
};

async function* pages(
  path: string,
  id: string,
  prior?: HistoryPage["health"],
  through?: string,
): AsyncGenerator<HistoryPage> {
  const { file, size } = await identity(path);
  const saved = Option.getOrUndefined(Schema.decodeUnknownOption(cursor)(prior?.checkpoint));
  if (saved?.file === file && saved.offset === size && prior?.status === "verified") return;
  const handle = await open(path, "r");
  try {
    let offset = 0;
    let fingerprint = "";
    let turn: string | undefined;
    let lastTime: number | undefined;
    let spoke = false;
    if (saved && prior && saved.offset <= size && saved.offset > 0) {
      // Resume interrupted scans directly. On append prove the prefix still matches first;
      // on truncate/rewrite replay from the header with the same native message keys.
      if (saved.file !== file) {
        for await (const line of records(handle, 0, saved.offset))
          fingerprint = digest(fingerprint, line);
      }
      if (saved.file === file || fingerprint === prior.fingerprint) {
        offset = saved.offset;
        turn = saved.turn;
        lastTime = saved.lastTime;
        spoke = saved.spoke;
        fingerprint = prior.fingerprint;
      } else fingerprint = "";
    }
    let inherited = offset ? undefined : through;
    let replay: string | undefined;
    let title: string | undefined;
    let internal: typeof origin.Type | undefined;
    let receipt: typeof input.Type | undefined;
    let entries: DialogueEntry[] = [];
    let count = 0;
    let start = offset;
    let safe = { offset, fingerprint, turn, lastTime, spoke };
    function page(status: HistoryPage["health"]["status"]): HistoryPage {
      return {
        ...(title ? { title } : null),
        entries,
        first: !spoke,
        health: {
          status,
          fingerprint: safe.fingerprint,
          checkpoint: JSON.stringify({
            version: 1,
            file,
            offset: safe.offset,
            turn: safe.turn,
            lastTime: safe.lastTime,
            spoke: safe.spoke,
          }),
        },
      };
    }
    for await (const line of records(handle, offset, size)) {
      const parsed = Schema.decodeUnknownOption(record)(line.toString("utf8"));
      if (Option.isNone(parsed)) break;
      const row = parsed.value;
      if (!offset && (row.type !== "session" || row.id !== id)) break;
      if (row.type === "session_info" && row.name) title = row.name;
      // Tool compaction re-appends the source dialogue under fresh IDs. The source
      // messages still exist above this marker; never index the transport copies.
      if (replay) {
        if (row.type === "custom" && row.customType === toolPruneProvenanceEntryType) {
          const provenance = Schema.decodeUnknownOption(
            Schema.Struct({ markerEntryId: Schema.String }),
          )(row.data);
          if (Option.isNone(provenance) || provenance.value.markerEntryId !== replay) break;
          replay = undefined;
        }
      } else if (inherited) {
        if (
          inherited === row.id ||
          inherited.startsWith(`entry-${row.id}-`) ||
          inherited === `entry-${row.id}`
        )
          inherited = undefined;
      } else if (row.type === "custom" && row.customType === toolPruneEntryType) {
        replay = row.id;
      } else if (row.type === "custom" && row.customType === internalInputEntryType) {
        internal = Option.getOrUndefined(Schema.decodeUnknownOption(origin)(row.data));
        if (!internal) break;
      } else if (row.type === "custom" && row.customType === recoveryInputEntryType) {
        receipt = Option.getOrUndefined(Schema.decodeUnknownOption(input)(row.data));
      } else if (row.type === "message" || row.type === "custom_message") {
        const message = row.message;
        if (row.type === "message" && !message) break;
        if (message && (message.role === "user" || message.role === "assistant")) {
          const { timestamp, role } = message;
          if (timestamp === undefined || message.content === undefined) break;
          if (role === "user") turn = receipt?.timestamp === timestamp ? receipt.turnId : row.id;
          const text = textFromContent(message.content);
          // A provider clock can move backwards (even to epoch time). Preserve the
          // native append order across pages; insertion ID breaks equal-time ties.
          lastTime = Math.max(timestamp, lastTime ?? timestamp);
          if (text)
            entries.push({
              id: row.id,
              role,
              text,
              timestamp: lastTime,
              ...(turn ? { turnId: turn } : null),
              ...(role === "user" && internal?.timestamp === timestamp
                ? { internal: internal.origin }
                : null),
              ...(message.stopReason === "toolUse" ? { interim: true } : null),
            });
        }
        receipt = undefined;
        internal = undefined;
      }
      offset += line.length;
      fingerprint = digest(fingerprint, line);
      count++;
      // A marker is part of its following message. Never persist its private payload in a cursor.
      if (internal || receipt || inherited || replay) continue;
      safe = { offset, fingerprint, turn, lastTime, spoke: spoke || entries.length > 0 };
      if (offset < size && (count >= batchRecords || offset - start >= batchBytes)) {
        yield page("unknown");
        spoke = safe.spoke;
        count = 0;
        start = offset;
        entries = [];
      }
    }
    const complete =
      safe.offset > 0 && safe.offset === size && (await identity(path)).file === file;
    yield page(complete ? "verified" : "gap");
  } finally {
    await handle.close();
  }
}

export const piHistoryPages = (
  path: string,
  id: string,
  prior?: HistoryPage["health"],
  through?: string,
) => Stream.fromAsyncIterable(pages(path, id, prior, through), (error) => error);
