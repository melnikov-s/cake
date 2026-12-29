import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Option, Schema } from "effect";
import type { IntegrationHistory } from "../../../../integration-sdk";
import { startCodex, type CodexServer } from "../../codex-server";
import { Conversation, usageOf } from "./conversation";
import { hydrateImage } from "./images";
import { signedIn } from "./models";
import { Item, Page, type Turn, Usage } from "./protocol";

export const pending = "pending:";
const Notes = Schema.Struct({
  attempts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      native: Schema.optionalKey(Schema.String),
      markdown: Schema.optionalKey(Schema.Boolean),
      /** The user ended its turn, so a restart doesn't go on with it. */
      stopped: Schema.optionalKey(Schema.Boolean),
      /** Cake's own request to go on with these messages after a restart. */
      continues: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  usage: Schema.optionalKey(Usage),
});
export type Notes = typeof Notes.Type;
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Notes));

/** Write delivery IDs before handing a message to stdio. A missing native
 * item after a crash isn't proof that it was never read. No transcript here. */
export function receipts(directory: string | undefined, threadId: string) {
  const file = directory && join(directory, encodeURIComponent(threadId) + ".json");
  let writing = Promise.resolve();
  return {
    async read(): Promise<Notes> {
      if (!file || threadId.startsWith(pending)) return { attempts: [] };
      const data = await readFile(file, "utf8");
      return Option.getOrThrowWith(
        decode(data),
        () => new Error("Cake couldn’t verify which messages Codex already received."),
      );
    },
    save(notes: Notes) {
      if (!file || !directory) return Promise.resolve();
      const content = JSON.stringify(notes);
      writing = writing.then(async () => {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await writeFile(file + ".new", content, { mode: 0o600 });
        await rename(file + ".new", file);
      });
      return writing;
    },
    flush: () => writing,
  };
}

export type SavedTurn = Pick<Turn, "id" | "status" | "error">;

/** Shows the saved thread. Returns the last native turn that worked on each message in it. */
export async function replay(
  env: NodeJS.ProcessEnv,
  server: CodexServer,
  threadId: string,
  notes: Notes,
  conversation: Conversation,
) {
  const turns = new Map<string, SavedTurn>();
  const attempt = (id: string | undefined) => notes.attempts.find((a) => a.id === id);
  if (notes.usage) conversation.usage = usageOf(notes.usage);
  let cursor: string | null | undefined;
  do {
    const page = await server.request("thread/turns/list", Page, {
      threadId,
      itemsView: "full",
      limit: 30,
      sortDirection: "asc",
      ...(cursor ? { cursor } : null),
    });
    for (const turn of page.data) {
      const known = notes.attempts.filter((a) => a.native === turn.id);
      const ids: string[] = [];
      for (const raw of turn.items) {
        if (!Schema.is(Item)(raw)) continue;
        const item = await hydrateImage(env, server, threadId, turn.id, raw);
        const id =
          item.type === "userMessage" ? (item.clientId ?? known[ids.length]?.id) : undefined;
        if (id) ids.push(id);
        const { continues, markdown } = attempt(id) ?? {};
        if (continues) {
          for (const input of continues) conversation.parts.delete(turns.get(input)?.id + ":end");
          continue;
        }
        conversation.item(item, true, id, markdown);
      }
      const inputs = ids.flatMap((id) => attempt(id)?.continues ?? [id]);
      conversation.finish(inputs, turn.status === "completed");
      const { items: _items, ...saved } = turn;
      for (const id of inputs) turns.set(id, saved);
      if (turn.status !== "completed")
        conversation.put({
          kind: "notice",
          id: turn.id + ":end",
          tone: "warning",
          title:
            turn.status === "failed"
              ? "Codex couldn’t finish this turn."
              : "This Codex turn was interrupted.",
          ...(turn.error?.message ? { detail: turn.error.message } : null),
        });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return turns;
}

export function history(env: NodeJS.ProcessEnv, dir: () => string | undefined): IntegrationHistory {
  async function load(threadId: string) {
    const conversation = new Conversation();
    if (threadId.startsWith(pending)) return conversation;
    const notes = await receipts(dir(), threadId).read();
    const server = await startCodex(env, new AbortController().signal, { session: {} });
    try {
      await signedIn(server);
      await replay(env, server, threadId, notes, conversation);
      return conversation;
    } finally {
      await server.close();
    }
  }
  return {
    async inspect({ nativeRef }) {
      return (await load(nativeRef)).snapshot();
    },
    async page({ nativeRef }, _cwd, cursor) {
      return (await load(nativeRef)).snapshot(cursor);
    },
    async receipt({ nativeRef }, _cwd, id) {
      return (await receipts(dir(), nativeRef).read()).attempts.some((a) => a.id === id)
        ? "consumed"
        : undefined;
    },
  };
}
