import { lstat, realpath } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Option, Schema } from "effect";
import { appDataDirectory } from "./program";

const errorStepType = 17;
const maxErrorPayloadBytes = 16_384;
const maxMetadataBlobBytes = 1024 * 1024;
const safeSessionId = /^[\w-]+$/;

const apiErrorPattern =
  /Error (\d{3}), Message: ((?:(?!, Status: |Error \d{3}, Message: ).)+), Status: ([A-Z_]+|\d{3}[^,\n]*)/s;
const statusErrorPattern = /((?<![A-Z_])[A-Z_]+|\d{3}) \(code (\d{3})\): (\P{Cc}+)/u;
const quotaExhaustedPattern = /\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b/;
const invalidThinkingSignaturePattern =
  /\bmessages\.\d+\.content\.\d+(?:\.thinking\.signature: Field required|: Invalid `signature` in `thinking` block)/;
const inlineMediaBudgetPattern = /\bmediaresolve: request inline media budget exceeded\b/;
const streamIdleTimeoutPattern = /\brequest failed: stream idle timeout\b/;
const networkIssueBannerPattern =
  /There was a network issue connecting to the server, please try again\./;
const validationRequiredPattern = /\breason"?\s*:\s*"?VALIDATION_REQUIRED\b/;

/** Length-delimited protobuf fields only; varints and fixed values are skipped. */
function protoFields(bytes: Uint8Array): readonly (readonly [number, Uint8Array])[] {
  const fields: (readonly [number, Uint8Array])[] = [];
  let offset = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; shift < 64; shift += 7) {
      const byte = bytes[offset++];
      if (byte === undefined) throw new Error("Truncated varint");
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
    throw new Error("Overlong varint");
  };
  while (offset < bytes.length) {
    const key = varint();
    const wire = key % 8;
    const field = Math.floor(key / 8);
    if (wire === 0) varint();
    else if (wire === 1) offset += 8;
    else if (wire === 5) offset += 4;
    else if (wire === 2) {
      const length = varint();
      if (offset + length > bytes.length) throw new Error("Truncated field");
      fields.push([field, bytes.subarray(offset, offset + length)]);
      offset += length;
    } else throw new Error("Unsupported wire type");
  }
  return fields;
}

const isNumber = Schema.is(Schema.Number);
const StepIndexRow = Schema.Struct({ idx: Schema.NullOr(Schema.Number) });
const LastStepRow = Schema.Struct({
  type: Schema.Number,
  payload: Schema.optional(Schema.NullOr(Schema.instanceOf(Uint8Array))),
});
const BlobRow = Schema.Struct({
  data: Schema.instanceOf(Uint8Array),
});

async function conversationDatabasePath(
  env: NodeJS.ProcessEnv,
  sessionId: string,
): Promise<string | undefined> {
  if (!safeSessionId.test(sessionId)) return undefined;
  const file = join(appDataDirectory(env), "conversations", `${sessionId}.db`);
  const info = await lstat(file).catch(() => undefined);
  return info?.isFile() && !info.isSymbolicLink() ? file : undefined;
}

function readDatabase<A>(file: string, read: (db: DatabaseSync) => A): A | undefined {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 100");
    return read(db);
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

export async function readLastStepIndex(
  env: NodeJS.ProcessEnv,
  sessionId: string,
): Promise<number> {
  const file = await conversationDatabasePath(env, sessionId);
  if (!file) return -1;
  return (
    readDatabase(file, (db) => {
      const hasSteps =
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'").get() !==
        undefined;
      if (!hasSteps) return -1;
      const row = Option.getOrUndefined(
        Schema.decodeUnknownOption(StepIndexRow)(
          db.prepare("SELECT max(idx) AS idx FROM steps").get(),
        ),
      );
      return row && isNumber(row.idx) ? row.idx : -1;
    }) ?? -1
  );
}

/**
 * Antigravity reports some upstream API failures as a normal chat message + `end_turn`, while
 * recording an `ERROR_MESSAGE` step in its local SQLite trajectory database. Inspecting only
 * steps added by the current prompt turns those silent failures into clear errors.
 */
export async function checkPromptFailure(
  env: NodeJS.ProcessEnv,
  sessionId: string,
  startIndex: number,
  stopReason: string,
): Promise<string | undefined> {
  let errorText: string | undefined;
  const file = await conversationDatabasePath(env, sessionId);
  if (file) {
    const step = readDatabase(file, (db) => {
      const hasSteps =
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'").get() !==
        undefined;
      if (!hasSteps) return undefined;
      const raw = db
        .prepare(
          "SELECT step_type AS type, substr(step_payload, 1, ?) AS payload FROM steps WHERE idx > ? ORDER BY idx DESC LIMIT 1",
        )
        .get(maxErrorPayloadBytes, startIndex);
      return Option.getOrUndefined(Schema.decodeUnknownOption(LastStepRow)(raw));
    });
    if (step?.type === errorStepType)
      errorText = new TextDecoder().decode(step.payload ?? new Uint8Array());
  }
  if (errorText === undefined && stopReason !== "refusal") return undefined;
  const text = errorText ?? "";
  if (stopReason === "refusal" || quotaExhaustedPattern.test(text))
    return "You have reached your Antigravity quota for this period.";
  if (invalidThinkingSignaturePattern.test(text))
    return "Antigravity’s saved conversation can no longer be sent to the model. Start a new session to continue.";
  if (inlineMediaBudgetPattern.test(text))
    return "Antigravity’s saved conversation holds more inline media than it can send to the model. Start a new session to continue.";
  if (validationRequiredPattern.test(text))
    return "Google requires account verification for this Antigravity account before continuing.";
  const api = apiErrorPattern.exec(text);
  if (api) return api[2]?.trim() || "Antigravity reported an API error.";
  const status = statusErrorPattern.exec(text);
  if (status) return status[3]?.trim() || "Antigravity reported an error.";
  if (streamIdleTimeoutPattern.test(text))
    return "Antigravity timed out waiting for a response from the server. Try again.";
  if (networkIssueBannerPattern.test(text))
    return "There was a network issue connecting to Antigravity. Try again.";
  return "Antigravity stopped this turn because of an error.";
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Whether the native session database exists and records a different workspace than `cwd`. */
export async function sessionBelongsToOtherWorkspace(
  env: NodeJS.ProcessEnv,
  sessionId: string,
  cwd: string,
): Promise<boolean> {
  const file = await conversationDatabasePath(env, sessionId);
  if (!file) return false;
  const uris = readDatabase(file, (db) => {
    const hasMeta =
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'trajectory_metadata_blob'",
        )
        .get() !== undefined;
    if (!hasMeta) return undefined;
    const rows = db
      .prepare("SELECT data FROM trajectory_metadata_blob WHERE length(data) <= ? LIMIT 2")
      .all(maxMetadataBlobBytes);
    if (rows.length !== 1) return undefined;
    const row = Option.getOrUndefined(Schema.decodeUnknownOption(BlobRow)(rows[0]));
    if (!row) return undefined;
    const found: string[] = [];
    try {
      for (const [field, value] of protoFields(row.data)) {
        if (field === 1) {
          for (const [nestedField, nestedValue] of protoFields(value))
            if (nestedField === 1) {
              const uri = utf8.decode(nestedValue).trim();
              if (uri) found.push(uri);
            }
        } else if (field === 7) {
          const uri = utf8.decode(value).trim();
          if (uri) found.push(uri);
        }
      }
    } catch {
      return undefined;
    }
    return found.length ? found : undefined;
  });
  if (!uris?.length) return false;
  const canonical = async (target: string) => {
    const resolved = await realpath(target).catch(() => resolve(target));
    return sep === "\\" ? resolved.toLowerCase() : resolved;
  };
  const current = await canonical(cwd);
  for (const uri of uris) {
    try {
      if ((await canonical(fileURLToPath(uri))) === current) return false;
    } catch {
      // Ignore malformed URI.
    }
  }
  return true;
}
