import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InterviewDefinition } from "../../../src/contracts/interviews/interview";
import type { WaitForPerson } from "../../../src/contracts/agent/cake-operation";
import { createCakeInterviewOperations } from "../../../src/domain/interviews/cake-interview-operations";
import {
  CAKE_OPERATION_DEADLINE_MS,
  withCakeOperationDeadline,
} from "../../../src/services/agent/runtime/cake-operation-deadline";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";

const request: InterviewDefinition = {
  protocol: "cake.request/v1",
  id: "choice",
  title: "Choose",
  responseSchema: { type: "object", properties: { answer: { type: "string" } } },
  view: { type: "form", fields: [{ id: "answer", label: "Answer", type: "text" }] },
  fallback: { markdown: "Choose an answer." },
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function openQuestion(signal: AbortSignal, waitForPerson?: WaitForPerson) {
  const answer = Promise.withResolvers<{ answer: string } | undefined>();
  const registry = new CakeOperationRegistry(
    createCakeInterviewOperations(
      { appendEntry: vi.fn() },
      { requestInterview: () => answer.promise },
    ),
  );
  const result = registry
    .invoke(
      { command: "interview.open", input: { request } },
      {
        signal,
        toolCallId: "call-1",
        runtime: { sessionId: "session-1", assistantEntryId: "assistant-1" },
        ...(waitForPerson ? { waitForPerson } : null),
      },
    )
    .then((value) => value.json);
  return { answer, result, registry };
}
const late = { interviewId: "call-1", cancelled: false, value: { answer: "late" } };

it("accepts an answer given long after the ordinary operation deadline", async () => {
  const { answer, result, registry } = openQuestion(new AbortController().signal);
  await vi.advanceTimersByTimeAsync(CAKE_OPERATION_DEADLINE_MS * 100);
  answer.resolve({ answer: "late" });
  expect(await result).toEqual(late);
  expect(registry.operationHelp("interview.open")).toContain("no time limit");
  expect(registry.operationHelp("interview.open")).not.toContain("5-minute");
});

it("pauses the outer deadline of a permanent chat too", async () => {
  // Durable chats bound the whole tool call, including the lookup before dispatch.
  const { signal } = new AbortController();
  let answer: ReturnType<typeof openQuestion>["answer"] | undefined;
  const result = withCakeOperationDeadline("interview.open", signal, (inner, waitForPerson) => {
    const question = openQuestion(inner, waitForPerson);
    answer = question.answer;
    return question.result;
  });
  await vi.advanceTimersByTimeAsync(CAKE_OPERATION_DEADLINE_MS * 3);
  answer?.resolve({ answer: "late" });
  expect(await result).toEqual(late);
});

it("spends the ordinary budget before and after the person's turn, and never during it", async () => {
  const answer = Promise.withResolvers<void>();
  const outcome = withCakeOperationDeadline(
    "sessions.mutate",
    new AbortController().signal,
    async (_signal, waitForPerson) => {
      // test-time: virtual — The simulated tool outlives the deadline on the fake JS clock.
      await new Promise((resolve) => setTimeout(resolve, 60_000));
      await waitForPerson(() => answer.promise);
      await new Promise<never>(() => undefined);
    },
  ).catch((error: unknown) => String(error));
  let settled = false;
  void outcome.then(() => {
    settled = true;
  });
  await vi.advanceTimersByTimeAsync(60_000 + CAKE_OPERATION_DEADLINE_MS * 2);
  answer.resolve();
  await vi.advanceTimersByTimeAsync(CAKE_OPERATION_DEADLINE_MS - 60_000 - 1);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await outcome).toContain("timed out after 300000ms");
});

it("ends at once when the turn is stopped, however long the question was open", async () => {
  const turn = new AbortController();
  const { result } = openQuestion(turn.signal);
  const outcome = result.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(CAKE_OPERATION_DEADLINE_MS * 3);
  const stopped = new Error("Stopped");
  turn.abort(stopped);
  expect(await outcome).toBe(stopped);
});
