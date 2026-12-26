import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import {
  answersBeforeLast,
  readEarlierAnswers,
} from "../../../src/domain/subagents/subagentAnswers";
import type { SubagentRecord } from "../../../src/services/storage/SubagentStorage";
import { SessionRuntimeError } from "../../../src/services/integrations/CakeSessionRuntimes";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { subagentHistoryFixture } from "../helpers/subagentStorageFixture";

const input = (turnId: string): UiPart => ({
  id: `input-${turnId}`,
  entryId: `input-${turnId}`,
  kind: "text",
  role: "user",
  text: "Input",
  status: "complete",
  turnId,
});
const text = (id: string, answers?: readonly string[], fields: object = {}): UiPart => ({
  id,
  entryId: id,
  kind: "text",
  role: "assistant",
  text: id,
  status: "complete",
  ...(answers ? { responseToTurnIds: answers } : null),
  ...fields,
});
const tool: UiPart = { id: "tool", kind: "tool", name: "read", input: "", state: "success" };
const answers = (
  parts: readonly UiPart[],
  { inputIds = ["a", "b"], pi = false, status = "complete" as "complete" | "error" } = {},
) => answersBeforeLast(parts, { inputIds, pi, status }).map(({ id }) => id);

describe("the answers a run gave before its last turn", () => {
  it("leaves out narration, and answers to earlier runs", () => {
    const old = [input("old"), text("before")];
    const run = [input("a"), text("narration"), tool, text("first"), input("b"), text("second")];
    expect(answers([...old, ...run], { pi: true })).toEqual(["first"]);
    expect(
      answers([
        input("old"),
        text("before", ["old"]),
        input("a"),
        text("narration"),
        text("first", ["a"]),
        input("b"),
        text("second", ["b"]),
      ]),
    ).toEqual(["first"]);
  });

  it("takes no text that an interruption or a failure cut off", () => {
    const cut = { incompleteResponse: true };
    const run = [input("a"), text("cut", undefined, cut), input("b"), text("second")];
    expect(answers(run, { pi: true })).toEqual([]);
    // Claude names no answer for a failed turn, and shows a steer before it was read.
    expect(answers([input("a"), text("narration"), input("b")], { status: "error" })).toEqual([]);
  });

  it("does not mistake a queued message for one that the worker has read", () => {
    const queued: UiPart = {
      ...input("b"),
      kind: "text",
      role: "user",
      text: "Input",
      status: "complete",
      entryId: undefined,
      deliveryState: "queued",
    };
    expect(answers([input("a"), text("first"), queued], { pi: true })).toEqual([]);
  });

  it("keeps the last answer apart from a later turn that said nothing", () => {
    const run = [input("a"), text("first", ["a"]), input("b")];
    expect(answers(run)).toEqual(["first"]);
    expect(answers(run, { status: "error" })).toEqual(["first"]);
    expect(answers([input("a"), input("b"), text("both", ["a", "b"])])).toEqual([]);
    // A steer that came too late became a turn of its own, though its row stands earlier.
    expect(answers([input("a"), input("b"), text("first", ["a"]), text("second", ["b"])])).toEqual([
      "first",
    ]);
  });
});

const { status: _status, ...saved } = subagentHistoryFixture();
const record: SubagentRecord = {
  ...saved,
  privateSessionDirectory: "/private",
  parentProfile: "CakeChatSession",
  parentSessionDirectory: "/chats",
  allowMutations: false,
  tools: [],
  inputReferences: [],
  messageReferences: [],
  notifyOnCompletion: true,
  completionId: "completion",
  completionDisposition: "pending",
  status: "running",
  pendingInputs: [],
  runInputIds: ["a", "b"],
};
const newest = [tool, text("second", ["b"])];
const unused = fakeCakeSessionRuntimes({});

it.effect("reads back through a long transcript to the run's first input", () =>
  Effect.gen(function* () {
    const pages: Record<string, { parts: UiPart[]; cursor?: string }> = {
      "2": { parts: [input("b"), tool], cursor: "1" },
      "1": { parts: [input("a"), text("first", ["a"])], cursor: "0" },
    };
    const found = yield* readEarlierAnswers(
      record,
      "complete",
      { parts: newest, historyCursor: "2" },
      { history: (cursor) => Effect.succeed(pages[cursor] ?? { parts: [] }) },
    );
    expect(found).toEqual([{ id: "first", entryId: "first", text: "first" }]);
  }).pipe(Effect.provide(unused)),
);

it.effect("reads the saved transcript of a stopped worker", () =>
  readEarlierAnswers(record, "aborted", { parts: [] }).pipe(
    Effect.map((found) => expect(found.map(({ id }) => id)).toEqual(["first"])),
    Effect.provide(
      fakeCakeSessionRuntimes({
        inspect: () =>
          Effect.succeed({
            workspacePath: "/project",
            sessionId: record.privateSessionId,
            sessionFile: "/private/worker",
            parts: [input("a"), text("first", ["a"]), input("b"), tool],
          }),
      }),
    ),
  ),
);

it.effect("keeps what is shown when older rows cannot be read", () =>
  readEarlierAnswers(
    record,
    "complete",
    { parts: [text("first", ["a"]), input("b"), ...newest], historyCursor: "1" },
    {
      history: () =>
        Effect.fail(new SessionRuntimeError({ operation: "history", message: "Gone" })),
    },
  ).pipe(
    Effect.map((found) => expect(found.map(({ id }) => id)).toEqual(["first"])),
    Effect.provide(unused),
  ),
);
