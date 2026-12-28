import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect, Fiber, Stream } from "effect";
import { afterEach, expect } from "vitest";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import type { CakeIntegration } from "../../../../src/integration-sdk";
import antigravity from "../../../../src/services/integrations/builtin/antigravity/adapter";
import { makeLimitShell } from "../../../../src/services/cake-chats/limitedShell";
import { CakeSessionRuntimes } from "../../../../src/services/integrations/CakeSessionRuntimes";
import { listOriginals, readOriginal } from "../../../../src/services/integrations/history-sources";
import { SessionCardStorage } from "../../../../src/services/storage/SessionCardStorage";
import type { FakeAgyState } from "../../../fixtures/fake-agy";
import { installFakeAgy } from "../../../helpers/fakeAgy";
import {
  inBackend,
  openIntegrationSession,
  sessionId,
  temporaryRoot,
} from "../../helpers/integrationSession";

afterEach(() => {
  // Nothing stubbed globally beyond tests/setup.ts.
});

const configuration = {
  integration: "cake.antigravity",
  provider: "antigravity",
  modelId: "default",
  thinkingLevel: "off",
  fastMode: false,
} as const;
const openSession = openIntegrationSession({ configuration });
const directories = (root: string) => ({
  workingDirectory: root,
  sessionDirectory: join(root, "sessions"),
});

const setup = Effect.fn("Test.setup")(function* (
  state?: FakeAgyState,
  chatCommandSeconds?: number,
) {
  const root = yield* temporaryRoot;
  const fake = installFakeAgy(root, state);
  yield* Effect.addFinalizer(() => Effect.promise(() => fake.ended()));
  const home = join(root, "home");
  yield* Effect.promise(() => mkdir(home));
  const env = { HOME: home, PATH: "/usr/bin:/bin", GEMINI_API_KEY: "secret", ...fake.env };
  const cake = <A, E, R>(use: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const plugin: CakeIntegration = antigravity(env);
      const dataDir = join(root, "data");
      yield* Effect.promise(async () => plugin.initialize?.({ dataDir }));
      return yield* inBackend(use, root, {
        ...plugin,
        open: (request) =>
          plugin.open({
            ...request,
            dataDir,
            ...(chatCommandSeconds === undefined
              ? null
              : { limitShell: makeLimitShell(join(root, "shells"), chatCommandSeconds) }),
          }),
      });
    });
  return { root, fake, env, cake };
});

const until = Effect.fn("Test.until")(function* <A, R>(
  read: Effect.Effect<A, unknown, R>,
  accept: (value: A) => boolean,
) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const value = yield* read;
    if (accept(value)) return value;
    yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 10)));
  }
  return yield* Effect.die(new Error("Timed out waiting for Antigravity session"));
});

it.live("stops a slow command in a permanent chat, and in no other session", () =>
  Effect.gen(function* () {
    const chat = yield* setup(undefined, 1);
    yield* chat.cake(
      Effect.gen(function* () {
        const session = yield* openSession;
        const quick = yield* session.ask("RUN_COMMAND echo quick; exit 3");
        expect(quick.answer).toMatch(/^Exit code 3: .*quick\s*$/);
        const slow = yield* session.ask("RUN_COMMAND echo begun; sleep 600 & sleep 600");
        expect(slow.answer).toMatch(/^Exit code 124: .*begun\s+Cake stopped this command/);
      }),
    );
    const other = yield* setup();
    yield* other.cake(
      Effect.gen(function* () {
        const { answer } = yield* (yield* openSession).ask("RUN_COMMAND sleep 1.5; echo finished");
        expect(answer).toMatch(/^Exit code 0: .*finished\s*$/);
      }),
    );
  }),
);

it.live(
  "streams thinking, tools, pre-edit diff, non-zero command failure, usage, and resumes cleanly after restart",
  () =>
    Effect.gen(function* () {
      const { root, fake, cake } = yield* setup();
      const live = yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          const streamed: UiPart[] = [];
          yield* session.handle.updates.pipe(
            Stream.runForEach((update) =>
              Effect.sync(() => {
                if (update._tag === "Event" && update.event.type === "part-updated")
                  streamed.push(update.event.part);
              }),
            ),
            Effect.forkScoped,
          );
          expect(yield* session.ask("Fix the greeting")).toMatchObject({
            outcome: "complete",
            answer: "The greeting now says **Hello**.",
          });
          expect(streamed).toContainEqual(
            expect.objectContaining({ kind: "reasoning", status: "streaming" }),
          );
          expect(streamed).toContainEqual(
            expect.objectContaining({ kind: "text", role: "assistant", status: "streaming" }),
          );
          return yield* until(session.handle.snapshot(), ({ usage }) => Boolean(usage?.context));
        }),
      );

      expect(live.parts.map((part) => (part.kind === "tool" ? part.name : part.kind))).toEqual([
        "text",
        "reasoning",
        "read",
        "edit",
        "bash",
        "bash",
        "text",
      ]);
      expect(live.parts.find((part) => part.kind === "tool" && part.name === "edit")).toMatchObject(
        {
          state: "success",
          diff: "@@ -1,1 +1,1 @@\n-Helo\n+Hello",
          filePath: expect.stringContaining("greeting.txt"),
        },
      );
      // agy reports run_command as completed even on non-zero exitCode; Cake marks it error.
      const bashRows = live.parts.filter((part) => part.kind === "tool" && part.name === "bash");
      expect(bashRows.map((row) => row.kind === "tool" && row.state)).toEqual(["success", "error"]);
      expect(live.usage).toEqual({
        tokens: { input: 120, output: 30, cacheRead: 40, cacheWrite: 0, total: 190 },
        cost: 0,
        context: { tokens: 4_000, contextWindow: 1_000_000, percent: 0.4 },
      });

      // Restart Cake: offline inspect reads transcript_full.jsonl without starting agy, and next prompt resumes.
      const startsBefore = fake.log().filter(({ event }) => event === "session/resume").length;
      yield* cake(
        Effect.gen(function* () {
          const target = { sessionId, ...directories(root) };
          const cold = yield* (yield* CakeSessionRuntimes).inspect(target);
          expect(cold.parts.some((p) => p.kind === "text" && p.text.includes("**Hello**"))).toBe(
            true,
          );
          const originals = yield* listOriginals(target, { sessionId });
          expect(originals.messages.map(({ role }) => role)).toEqual(["user", "assistant"]);
          expect(
            yield* readOriginal(target, { entryId: originals.messages[1]!.entryId }),
          ).toMatchObject({ text: "The greeting now says **Hello**." });

          const session = yield* openSession;
          expect(yield* session.ask("And now?")).toMatchObject({
            outcome: "complete",
            answer: "Echo (gemini-4-neon/high): And now?",
          });
        }),
      );
      expect(fake.log().filter(({ event }) => event === "session/resume")).toHaveLength(
        startsBefore + 1,
      );
    }),
);

it.live(
  "passes systemPrompt.append and eagerMcpServers, strips AGENTS.md, and runs Cake MCP tools onto their row",
  () =>
    Effect.gen(function* () {
      const { root, fake, cake } = yield* setup();
      yield* Effect.promise(() => writeFile(join(root, "AGENTS.md"), "Unique project rule 9911."));
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          expect(yield* session.ask("CALL_CAKE_HTML")).toMatchObject({
            outcome: "complete",
            answer: "Shown visual.",
          });
          const cards = yield* (yield* SessionCardStorage).get(sessionId);
          expect(cards.map(({ callId }) => callId)).toContain("mcp-call-1");
        }),
      );
      const started = fake
        .log()
        .find(({ event, meta }) => event === "session/new" && meta !== null);
      expect(started?.mcpServerNames).toEqual(["cake"]);
      expect(started?.meta?.antigravity?.eagerMcpServers).toEqual(["cake"]);
      expect(started?.meta?.antigravity?.systemPrompt?.append).toBeTypeOf("string");
      expect(started?.meta?.antigravity?.systemPrompt?.append).not.toContain(
        "Unique project rule 9911.",
      );
      expect(started?.meta?.antigravity?.systemPrompt?.append).toContain("mcp_cake_cake");
    }),
);

it.live(
  "switches model and effort live, stops an in-flight turn, and surfaces hidden SQLite quota failures",
  () =>
    Effect.gen(function* () {
      const { fake, cake } = yield* setup();
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          expect(yield* session.ask("First")).toMatchObject({
            answer: "Echo (gemini-4-neon/high): First",
          });
          yield* session.handle.applyConfiguration({
            ...configuration,
            modelId: "gemini-4-carbon",
            options: { effort: "low" },
          });
          expect(yield* session.ask("Second")).toMatchObject({
            answer: "Echo (gemini-4-carbon/low): Second",
          });
          // Refuses session-replacing slash commands.
          const refused = yield* Effect.flip(session.handle.prompt("/clear"));
          expect(refused.message).toContain("/clear doesn’t work here");

          // Native interaction_* permission questions route through Cake's interview card.
          const asking = yield* session.send("ASK_INTERACTION");
          const question = yield* session.nextQuestion;
          yield* session.respond(question, { cancelled: false, value: { choice: "green" } });
          expect(yield* Fiber.join(asking)).toMatchObject({ outcome: "complete" });
          const afterQuestion = yield* session.handle.snapshot();
          expect(
            afterQuestion.parts.some((p) => p.kind === "text" && p.text.includes("Picked: green")),
          ).toBe(true);

          // Stop cancels an in-flight turn and recycles the process so later turns stay healthy.
          const waiting = yield* session.send("WAIT_FOREVER");
          yield* until(session.handle.snapshot(), ({ streaming }) => streaming);
          yield* session.handle.abort({ by: "user" });
          expect(yield* Fiber.join(waiting)).toMatchObject({ outcome: "aborted" });
          expect(yield* session.ask("After stop")).toMatchObject({
            outcome: "complete",
            answer: "Echo (gemini-4-carbon/low): After stop",
          });

          // Hidden quota failure recorded in SQLite trajectory DB fails the turn cleanly.
          fake.set({ quotaFailure: true });
          expect(yield* session.ask("Hit quota")).toMatchObject({
            outcome: "failed",
          });
        }),
      );
    }),
);

it.live.each([
  { session: "a read-only session", limits: { readOnly: true } },
  {
    session: "a session that may only read for now",
    limits: { refusal: async () => "Ask first." },
  },
])("refuses to change files in $session", ({ limits }) =>
  Effect.gen(function* () {
    const { root, env } = yield* setup();
    const plugin: CakeIntegration = antigravity(env);
    const dataDir = join(root, "data");
    yield* Effect.promise(async () => plugin.initialize?.({ dataDir }));
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.ask("Fix the greeting");
        const { parts } = yield* session.handle.snapshot();
        expect(parts.find((part) => part.kind === "tool" && part.name === "edit")).toMatchObject({
          state: "error",
        });
      }),
      root,
      { ...plugin, open: (request) => plugin.open({ ...request, dataDir, ...limits }) },
    );
    const greeting = yield* Effect.promise(() => readFile(join(root, "greeting.txt"), "utf8"));
    expect(greeting).toBe("Helo\n");
  }),
);

it.live(
  "uses Cake’s host-managed queue for queueing, editing, reordering, pausing, and send-now on Antigravity",
  () =>
    Effect.gen(function* () {
      const { cake } = yield* setup();
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openSession;
          const { handle } = session;
          const initial = yield* handle.snapshot();
          expect(initial.integrationCapabilities).toMatchObject({
            queue: true,
            steer: true,
            queueEdit: true,
            queueMove: true,
            queuePause: true,
            queueSteer: true,
            queueSendNow: true,
          });

          const settled: { turnId: string; outcome: string }[] = [];
          yield* handle.lifecycle.pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                if (event._tag === "TurnSettled")
                  settled.push({ turnId: event.turnId, outcome: event.outcome });
              }),
            ),
            Effect.forkScoped,
          );

          const t1 = yield* handle.prompt("WAIT_FOREVER");
          yield* until(handle.snapshot(), ({ streaming }) => streaming);

          const t2 = yield* handle.followUp("Second");
          const t3 = yield* handle.followUp("Third");
          yield* handle.updateQueuedMessage(t2, "Second edited");
          yield* handle.reorderPendingMessage({ itemId: t3, position: 1 });
          expect((yield* handle.listQueuedMessages()).followUp).toEqual(["Third", "Second edited"]);

          // Send now interrupts WAIT_FOREVER, sends t3 immediately, then drains t2 in order.
          yield* handle.sendQueuedMessageNow(t3);
          yield* until(
            Effect.sync(() => settled),
            (list) =>
              list.some((s) => s.turnId === t1 && s.outcome === "aborted") &&
              list.some((s) => s.turnId === t3 && s.outcome === "complete") &&
              list.some((s) => s.turnId === t2 && s.outcome === "complete"),
          );

          const snap = yield* handle.snapshot();
          const assistantTexts = snap.parts.flatMap((part) =>
            part.kind === "text" && part.role === "assistant" ? [part.text] : [],
          );
          expect(assistantTexts).toEqual([
            "Echo (gemini-4-neon/high): Third",
            "Echo (gemini-4-neon/high): Second edited",
          ]);
        }),
      );
    }),
);
