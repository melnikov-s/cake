import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Option, Schema } from "effect";
import type { IntegrationHistory } from "../../../../integration-sdk";
import { startCodex, type CodexServer } from "../../codex-server";
import { Conversation, usageOf } from "./conversation";
import { hydrateImage } from "./images";
import { signedIn } from "./models";
import { Item, Page, Usage } from "./protocol";

export const pending = "pending:";
const Notes = Schema.Struct({
  attempts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      native: Schema.optionalKey(Schema.String),
      markdown: Schema.optionalKey(Schema.Boolean),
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

export async function replay(
  env: NodeJS.ProcessEnv,
  server: CodexServer,
  threadId: string,
  notes: Notes,
  conversation: Conversation,
) {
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
        conversation.item(item, true, id, notes.attempts.find((a) => a.id === id)?.markdown);
      }
      conversation.finish(ids, turn.status === "completed");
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
