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
  /** Fingerprint of the Cake instructions that Claude last received. */
  instructions: Schema.optionalKey(Schema.String),
  /** The latest message that Claude began to answer, and whether it finished. The transcript
   * does not always say. */
  turn: Schema.optionalKey(Schema.Struct({ uuid: Schema.String, complete: Schema.Boolean })),
  /** The Claude session this one continues without its tool activity, and what that one used. */
  prunedFrom: Schema.optionalKey(
    Schema.Struct({
      sessionId: Schema.String,
      /** Its last line at that time, and when that was. It can go on by itself. */
      through: Schema.optionalKey(Schema.String),
      at: Schema.optionalKey(Schema.Number),
      spent: Schema.optionalKey(Spent),
    }),
  ),
  /** The error that ended this session's part of a reply, which another session finished. */
  exceeded: Schema.optionalKey(Schema.String),
  /** Messages that Claude was given again after a Stop, by the ID it then had for each. Claude Code
   * drops a second message with the same ID. */
  givenAgain: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        /** The ID that it would have had. */
        id: Schema.String,
        /** Claude read it together with the message after it. */
        together: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
  /** Claude Code deleted an earlier conversation in this session. */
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
