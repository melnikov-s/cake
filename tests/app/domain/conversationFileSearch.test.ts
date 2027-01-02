import { it } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { expect, vi } from "vitest";
import type { ConversationHistoryPage } from "../../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { findFiles } from "../../../src/domain/conversations/sessionChats";
import {
  SessionRuntimeError,
  type CakeSessionHandle,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";

const text = (id: string, body: string, role: "assistant" | "user" = "assistant"): UiPart => ({
  kind: "text",
  id,
  role,
  text: body,
  status: "complete",
});
const upload: UiPart = {
  kind: "attachment",
  id: "upload",
  name: "shot.png",
  mediaType: "image/png",
  attachmentKind: "image",
  data: "cG5n",
};
const publication: UiPart = {
  kind: "tool",
  id: "publication",
  name: "cake",
  input: "",
  state: "success",
  artifactId: "report",
};

/** Newest page first, as `previous` reads them. */
const pages: Record<string, ConversationHistoryPage> = {
  p3: { parts: [text("prose-3", "Nothing here")], cursor: "p2" },
  p2: {
    parts: [
      text("prose-2", "See [the code](src/app.ts)"),
      text("image-2", "![Chart](/tmp/chart.png)"),
      text("question", "What is this?", "user"),
      upload,
    ],
    cursor: "p1",
    newerCursor: "p3",
  },
  p1: {
    parts: [publication, text("sound-1", "[Recording](/tmp/a.mp3)")],
    newerCursor: "p2",
  },
};

const withHistory = (read: (cursor: string) => Effect.Effect<ConversationHistoryPage>) =>
  Effect.provide(
    fakeCakeSessionRuntimes({
      acquireSession: () =>
        Effect.succeed({
          history: read,
          events: Stream.empty,
        } as unknown as CakeSessionHandle),
    }),
  );
const ids = ({ parts }: ConversationHistoryPage) => parts.map(({ id }) => id);

it.effect(
  "returns only messages that may have such a file, from the nearest page that has one",
  () =>
    Effect.gen(function* () {
      const read = vi.fn((cursor: string) => Effect.succeed(pages[cursor]!));
      const search = { sessionId: "session", cursor: "p3", direction: "previous" as const };
      const images = yield* findFiles({ ...search, type: "image" }).pipe(withHistory(read));
      // The question stays with its attachment.
      expect(ids(images)).toEqual(["image-2", "question", "upload"]);
      expect(images.cursor).toBe("p1");
      expect(read.mock.calls.map(([cursor]) => cursor)).toEqual(["p3", "p2"]);

      const sounds = yield* findFiles({ ...search, type: "audio" }).pipe(withHistory(read));
      // Only reading the artifact tells its type.
      expect(ids(sounds)).toEqual(["publication", "sound-1"]);
      expect(sounds.cursor).toBeUndefined();

      const newer = yield* findFiles({
        sessionId: "session",
        cursor: "p1",
        direction: "next",
        type: "image",
      }).pipe(withHistory(read));
      expect(ids(newer)).toEqual(["publication"]);
      expect(newer.cursor).toBe("p2");
    }),
);

it.effect("ends when the history has no such file or does not go on", () =>
  Effect.gen(function* () {
    const search = { sessionId: "session", cursor: "p3", direction: "previous" as const };
    const none = yield* findFiles({ ...search, type: "image" }).pipe(
      withHistory(() => Effect.succeed({ parts: [text("prose", "Nothing")] })),
    );
    expect(none).toEqual({ parts: [] });
    const stuck = vi.fn(() => Effect.succeed({ parts: [], cursor: "p3" }));
    expect(yield* findFiles({ ...search, type: "image" }).pipe(withHistory(stuck))).toEqual({
      parts: [],
    });
    expect(stuck).toHaveBeenCalledOnce();
  }),
);

it.effect("is refused where the history is refused", () =>
  Effect.gen(function* () {
    const error = yield* findFiles({
      sessionId: "private",
      cursor: "p3",
      direction: "previous",
      type: "image",
    }).pipe(
      Effect.provide(
        fakeCakeSessionRuntimes({
          acquireSession: () =>
            Effect.fail(
              new SessionRuntimeError({ operation: "acquireSession", message: "Not allowed" }),
            ),
        }),
      ),
      Effect.flip,
    );
    expect(error.message).toContain("Not allowed");
  }),
);
