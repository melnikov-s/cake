import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Option, Schema } from "effect";
import { countDiskWrite } from "../../../diagnostics/disk-write-ledger";

const Spent = Schema.Struct({
  tokens: Schema.Struct({
    input: Schema.Number,
    output: Schema.Number,
    cacheRead: Schema.Number,
    cacheWrite: Schema.Number,
    total: Schema.Number,
  }),
  cost: Schema.Number,
});

/** Facts about a session that its transcript leaves out. Never conversation text. */
const Notes = Schema.Struct({
  /** Totals reported after the latest turn. */
  usage: Schema.optionalKey(
    Schema.Struct({
      ...Spent.fields,
      context: Schema.optionalKey(
        Schema.Struct({
          tokens: Schema.NullOr(Schema.Number),
          contextWindow: Schema.Number,
          percent: Schema.NullOr(Schema.Number),
        }),
      ),
    }),
  ),
  /** Fingerprint of the Cake instructions that Antigravity last received. */
  instructions: Schema.optionalKey(Schema.String),
  /** The latest message that Antigravity began to answer, and whether it finished. */
  turn: Schema.optionalKey(Schema.Struct({ id: Schema.String, complete: Schema.Boolean })),
  /** Turn IDs of user messages already delivered to this session, in order of delivery. */
  turnIds: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Antigravity no longer has this conversation on disk. */
  lost: Schema.optionalKey(Schema.Boolean),
});
export interface Notes extends Schema.Schema.Type<typeof Notes> {}

const document = Schema.fromJsonString(Notes);

/** One small file per session in the integration's private directory. */
export function sessionNotes(dataDir: string | undefined, sessionId: string) {
  if (!dataDir)
    return {
      read: async (): Promise<Notes> => ({}),
      write: async (_notes: Notes): Promise<void> => undefined,
      saved: async (): Promise<void> => undefined,
    };
  const directory = join(dataDir, "sessions");
  const file = join(directory, `${encodeURIComponent(sessionId)}.json`);
  let writes = Promise.resolve();
  return {
    async read(): Promise<Notes> {
      const source = await readFile(file, "utf8").catch(() => "{}");
      return Option.getOrElse(Schema.decodeUnknownOption(document)(source), () => ({}));
    },
    /** In order, and never half written. */
    write(notes: Notes) {
      writes = writes.then(async () => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const content = Schema.encodeSync(document)(notes);
        await writeFile(`${file}.new`, content, { mode: 0o600 });
        countDiskWrite(file, content);
        await rename(`${file}.new`, file);
      });
      return writes;
    },
    /** Resolves once everything written so far is on disk. */
    saved: () => writes.catch(() => undefined),
  };
}
