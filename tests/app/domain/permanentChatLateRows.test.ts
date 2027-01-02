import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Stream } from "effect";
import type {
  Attachment,
  ConversationSnapshot,
  UiPart,
} from "../../../src/contracts/conversations/session-contract";
import * as permanentChat from "../../../src/domain/cake-chats/permanentChat";
import type {
  CakeSessionHandle,
  CakeSessionRuntimeAcquireOptions,
  SessionRuntimeUpdate,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { ChatMemoryStorage } from "../../../src/services/storage/ChatMemoryStorage";
import { partsFromMessage } from "../../../src/services/pi/runtime/message-projection";
import { imageContent, promptText } from "../../../src/services/pi/runtime/user-message-transport";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { unstubbed } from "../../helpers/fakes/unstubbed";
import { chat, project, withPermanentChats } from "../helpers/permanentChatFixture";

const reply: Attachment = {
  kind: "input",
  id: "00000000-0000-4000-8000-000000000001",
  name: "Reply to message",
  mimeType: "text/plain",
  byteLength: 5,
};
const runtime: CakeSessionRuntimeAcquireOptions["runtime"] = {
  cwd: project,
  agentDir: project,
  sessionDir: project,
  requestUi: async () => undefined,
};
const image: Attachment = { kind: "image", name: "a.png", mimeType: "image/png", data: "aGk=" };

/** One message as Pi shows it: its live rows, one by one, and its rows from the session's file. */
const message = (index: number, attachments: Attachment[], text = "Look at this") => {
  const content = {
    role: "user",
    timestamp: index,
    content: [{ type: "text", text: promptText(text, attachments) }, ...imageContent(attachments)],
  };
  return {
    live: partsFromMessage(content, `live-user-${index}`),
    saved: partsFromMessage(content, `entry-${index}`, false, `${index}`),
  };
};
const live = (part: UiPart): SessionRuntimeUpdate => ({
  _tag: "Event",
  event: { type: "part-updated", sessionId: "session", part },
});
const snapshotOf = (parts: readonly UiPart[]): ConversationSnapshot => ({
  workspacePath: project,
  sessionId: "session",
  sessionFile: "",
  parts: [...parts],
  models: [],
  thinkingLevel: "off",
  availableThinkingLevels: [],
  streaming: true,
  diagnostics: [],
  commands: [],
  compatibility: { resources: [], diagnostics: [] },
  extensionUi: { statuses: [] },
  tree: [],
});
const saved = (...parts: readonly UiPart[]): SessionRuntimeUpdate => ({
  _tag: "Snapshot",
  snapshot: snapshotOf(parts),
});

/** How many messages and attachments the interface shows after each update of the session. */
const counts = (updates: readonly SessionRuntimeUpdate[], previous?: readonly UiPart[]) =>
  withPermanentChats(
    Effect.gen(function* () {
      if (previous)
        yield* (yield* ChatMemoryStorage).startSource(
          {
            ...chat,
            sessionId: "continued",
            integration: "pi",
            reason: "context-limit",
            startedAt: 2,
          },
          { instructions: "", continues: "turn" },
        );
      const done = yield* Deferred.make<void>();
      const shown = new Map<string, string>();
      const history: string[] = [];
      const end: SessionRuntimeUpdate = {
        _tag: "Event",
        event: { type: "streaming", sessionId: "session", streaming: true },
      };
      const handle: Partial<CakeSessionHandle> = {
        snapshot: () => Effect.succeed(snapshotOf([])),
        updates: Stream.fromIterable([...updates, end]),
      };
      yield* permanentChat
        .open({
          chat: {
            address: chat.chatId,
            scope: chat,
            workingDirectory: project,
            sessionDirectory: project,
          },
          options: { profile: { _tag: "CakeChatSession" }, runtime },
          compose: () => unstubbed("compose"),
          guidance: () => Effect.succeed({}),
          commandsBeforeSession: () => Effect.succeed([]),
          readSkill: () => Effect.succeed(undefined),
          limitShell: async (shell) => shell,
          onReplyEnded: () => Effect.void,
          emit: (event) => {
            if (event.type === "streaming") return Deferred.doneUnsafe(done, Effect.void);
            if (event.type === "snapshot") {
              shown.clear();
              for (const { id, kind } of event.snapshot.parts ?? []) shown.set(id, kind);
            } else if (event.type === "part-updated") shown.set(event.part.id, event.part.kind);
            const kinds = [...shown.values()];
            const count = (kind: string) => kinds.filter((value) => value === kind).length;
            history.push(`${count("text")} text, ${count("attachment")} attached`);
          },
        })
        .pipe(
          Effect.provide(
            fakeCakeSessionRuntimes({
              inspect: () => Effect.succeed(snapshotOf(previous ?? [])),
              // SAFETY: the chat only reads and observes its session here, which is all that the fake has.
              acquire: () => Effect.succeed(handle as CakeSessionHandle),
            }),
          ),
        );
      yield* Deferred.await(done);
      return history;
    }),
  );

describe("a live row that comes after its saved one", () => {
  it.effect.each([
    ["a quoted reply", reply],
    ["an image", image],
  ] as const)("shows %s once, whenever the snapshot comes", ([, attachment]) =>
    Effect.gen(function* () {
      const one = message(1, [attachment]);
      const [text, attached] = one.live;
      expect(one.live.map(({ kind }) => kind)).toEqual(["text", "attachment"]);
      const whole = "1 text, 1 attached";
      expect(yield* counts([live(text!), live(attached!), saved(...one.saved)])).toEqual([
        "1 text, 0 attached",
        whole,
        whole,
      ]);
      expect(yield* counts([saved(...one.saved), live(text!), live(attached!)])).toEqual([whole]);
      expect(yield* counts([live(text!), saved(...one.saved), live(attached!)])).toEqual([
        "1 text, 0 attached",
        whole,
      ]);
    }),
  );

  it.effect(
    "shows a continued request only in its first session, even if live rows arrive after settlement",
    () =>
      Effect.gen(function* () {
        const original = message(1, [image]);
        const repeated = message(2, [image]);
        const next = message(3, [image]);
        const history = yield* counts(
          [saved(...repeated.saved), ...repeated.live.map(live), ...next.live.map(live)],
          original.saved,
        );
        expect(history).toEqual(["1 text, 1 attached", "2 text, 1 attached", "2 text, 2 attached"]);
      }),
  );

  it.effect("keeps what the user attached twice, in one message or in two", () =>
    Effect.gen(function* () {
      const first = message(1, [reply, reply]);
      const second = message(2, [reply]);
      const history = yield* counts([
        saved(...first.saved),
        ...first.live.map(live),
        ...second.live.map(live),
        saved(...first.saved, ...second.saved),
      ]);
      expect(history).toEqual([
        "1 text, 2 attached",
        "2 text, 2 attached",
        "2 text, 3 attached",
        "2 text, 3 attached",
      ]);
    }),
  );
});
