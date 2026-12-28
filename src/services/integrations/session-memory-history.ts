import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { Effect, Option, Schema, Stream } from "effect";
import { ChatMemoryError } from "../../contracts/cake-chats/chat-memory";
import { inputCardId } from "../../contracts/conversations/session-card";
import { SessionCardStorage } from "../storage/SessionCardStorage";
import { cardOriginal, indexCards } from "./cards";
import type { HistoryPage } from "../pi/session-memory-history";
import type { SessionBinding } from "../storage/SessionBindingStorage";
import { integrationDialogue } from "./dialogue";
import { IntegrationRegistry } from "./IntegrationRegistry";

const checkpoint = Schema.fromJsonString(
  Schema.Struct({
    head: Schema.String,
    revision: Schema.optionalKey(Schema.String),
    cursor: Schema.optionalKey(Schema.String),
    offset: Schema.Int,
  }),
);

/** One cold adapter page in memory; even adapters without pagination commit in small batches. */
export function integrationHistoryPages(row: SessionBinding, prior?: HistoryPage["health"]) {
  const binding = {
    sessionId: row.sessionId,
    integrationId: row.integration,
    nativeRef: row.nativeRef,
  };
  return Stream.unwrap(
    Effect.gen(function* () {
      const registry = yield* IntegrationRegistry;
      const cards = indexCards(yield* (yield* SessionCardStorage).get(row.sessionId));
      const { history } = yield* registry.reader(row.integration);
      if (!history)
        return yield* new ChatMemoryError({
          operation: "backfill",
          message: "Saved history unavailable",
        });
      const saved = Option.getOrUndefined(
        Schema.decodeUnknownOption(checkpoint)(prior?.checkpoint),
      );
      // Both local adapters expose the complete original messages from inspect(). Only
      // their display parts are paginated, and asking for each page reloads the whole file.
      const local = row.integration === "cake.claude" || row.integration === "cake.antigravity";
      const revision = local
        ? yield* Effect.tryPromise(async () => {
            const path = await history.transcriptFile?.(binding, row.workingDirectory);
            if (!path) return undefined;
            const { dev, ino, size, ctimeNs, mtimeNs } = await stat(path, { bigint: true });
            return createHash("sha256")
              .update(`${dev}:${ino}:${size}:${ctimeNs}:${mtimeNs}`)
              .update(
                JSON.stringify([
                  row.nativeRef,
                  row.modifiedAt,
                  row.fork?.through,
                  [...cards.keys()],
                ]),
              )
              .digest("hex");
          })
        : undefined;
      if (local && !revision)
        return Stream.succeed<HistoryPage>({
          first: false,
          entries: [],
          health: {
            status: "gap",
            fingerprint: prior?.fingerprint ?? "",
            checkpoint: prior?.checkpoint ?? "",
          },
        });
      if (revision && prior?.status === "verified" && saved?.revision === revision)
        return Stream.empty;
      async function* pages(resuming: boolean): AsyncGenerator<HistoryPage> {
        if (!history) return;
        let cursor: string | undefined;
        let head = "";
        let fingerprint = "";
        let resume =
          resuming && prior?.status === "unknown" && (saved?.cursor || saved?.offset)
            ? saved
            : undefined;
        let first = true;
        const seen = new Set<string>();
        for (;;) {
          const snapshot =
            cursor === undefined
              ? await history.inspect(binding, row.workingDirectory)
              : await history.page?.(binding, row.workingDirectory, cursor);
          if (!snapshot) throw new Error("Missing history page");
          const title = row.name ?? snapshot.title;
          const through =
            snapshot.parts?.findLastIndex((part) => part.id === row.fork?.through) ?? -1;
          const entries = integrationDialogue(
            snapshot,
            row.createdAt,
            0,
            row.fork?.through,
          ).flatMap((entry) => {
            if (entry.role !== "user" || !entry.turnId) return [entry];
            if (cards.get(inputCardId(entry.turnId))?.kind === "input") return [];
            const original = cardOriginal(cards, entry.turnId);
            return [original ? { ...entry, original } : entry];
          });
          const next = !local && through < 0 ? snapshot.cursor : undefined;
          const incomplete =
            snapshot.streaming ||
            (next !== undefined && (!history.page || seen.has(next))) ||
            (local &&
              snapshot.parts?.some(
                (part) =>
                  part.kind === "notice" &&
                  (part.id.endsWith("-transcript-unreadable") ||
                    part.id.endsWith("-transcript-missing")),
              ));
          if (first) {
            head = createHash("sha256")
              .update(JSON.stringify([row.nativeRef, next, entries]))
              .digest("hex");
            if (resume?.head !== head) resume = undefined;
            if (
              resuming &&
              prior?.status === "verified" &&
              saved?.head === head &&
              !next &&
              !incomplete
            )
              return;
            if (resume && prior) {
              fingerprint = prior.fingerprint;
              if (resume.cursor !== undefined) {
                cursor = resume.cursor;
                first = false;
                continue;
              }
            }
          }
          let offset = resume?.offset ?? 0;
          resume = undefined;
          do {
            const batch = entries.slice(offset, offset + 128);
            fingerprint = createHash("sha256")
              .update(fingerprint)
              .update(JSON.stringify(batch))
              .digest("hex");
            const end = offset + batch.length;
            const last = end >= entries.length;
            yield {
              first: first && !offset,
              entries: batch,
              ...(title ? { title } : null),
              health: {
                checkpoint: JSON.stringify({
                  head,
                  revision,
                  cursor: last ? next : cursor,
                  offset: last ? 0 : end,
                }),
                fingerprint,
                status: !last
                  ? "unknown"
                  : incomplete
                    ? "gap"
                    : next === undefined
                      ? "verified"
                      : "unknown",
              },
            };
            offset = end;
          } while (offset < entries.length);
          if (next === undefined || incomplete) return;
          seen.add(next);
          first = false;
          cursor = next;
        }
      }
      async function* changedPages() {
        // The adapter owns its cursors. A matching newest page alone says nothing about
        // an older page. Compare the full bounded stream before replaying an existing index.
        if (!local && prior?.status === "verified") {
          let last: HistoryPage | undefined;
          for await (const page of pages(true)) last = page;
          if (
            !last ||
            (last.health.status === "verified" && last.health.fingerprint === prior.fingerprint)
          )
            return;
        }
        yield* pages(prior?.status !== "verified");
      }
      return Stream.fromAsyncIterable(
        changedPages(),
        (cause) => new ChatMemoryError({ operation: "backfill", message: String(cause) }),
      );
    }),
  );
}
