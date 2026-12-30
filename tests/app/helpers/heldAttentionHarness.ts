import { Context, Effect, Layer, ManagedRuntime } from "effect";
import {
  SessionRuntimeError,
  type CakeSessionHandle,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import {
  messageReference,
  type MessageReadResult,
} from "../../../src/contracts/conversations/message-reference";
import type { SendStep } from "../../../src/services/integrations/send-step";
import { projectTodoLayer } from "./projectTodoHarness";
import type { ProjectTodos } from "../../../src/contracts/projects/project-todos";
import { familyStorageHarness } from "./familyStorageHarness";
import { snapshot } from "./piRuntimeFixture";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { fakeTaskInputStorage } from "../../helpers/fakes/taskInputStorage";

export const unusedMessageLookupLayer = Layer.mergeAll(
  fakeManagedWorktrees(),
  fakeSessionArchiveStorage(),
  Layer.succeed(ProjectSessionConfiguration, {
    agentDirectory: "/test/agent",
    sessionDirectory: "/test/sessions",
    resolvedSessionDirectory: "/test/resolved",
  }),
);

class TestHandle extends Context.Service<TestHandle, CakeSessionHandle>()(
  "test/HeldAttentionHandle",
) {}
export const producer = projectChatSessionId("/producer");
export const originalRef = messageReference(producer, "46866");
export const originalText = "The investigation found the exact merge responsiveness failure.";
export const originalPage: MessageReadResult = {
  message: {
    ref: originalRef,
    link: originalRef,
    sessionId: producer,
    entryId: "46866",
    parentId: null,
    timestamp: "2026-11-08T07:28:56.682Z",
    role: "assistant",
    active: true,
    inputRefs: [],
    hasImages: false,
  },
  text: originalText,
  totalChars: originalText.length,
  offset: 0,
  nextOffset: null,
  truncated: false,
};

export function heldAttentionHarness(
  options: { initialTodos?: ProjectTodos; files?: Map<string, string> } = {},
) {
  const storage = familyStorageHarness(options.files);
  const submitted = Promise.withResolvers<void>();
  const submissions: Parameters<CakeSessionHandle["submit"]>[0][] = [];
  const acquired: string[] = [];
  const receipts = new Map<string, "pending" | "consumed" | "canceled">();
  const state = {
    streaming: false,
    sourceAvailable: true,
    reject: false,
    publishFail: false,
    cancelOnSubmit: false,
    beforeSubmit: undefined as Effect.Effect<void, SessionRuntimeError> | undefined,
    afterSubmit: undefined as (() => void) | undefined,
    sendStep: undefined as SendStep | undefined,
  };
  const handles = Layer.mock(TestHandle, {
    profile: "CakeChatSession",
    admittedDigestIds: () => Effect.succeed([]),
    prompt: (text) =>
      Effect.sync(() => {
        const turnId = crypto.randomUUID();
        submissions.push({ turnId, delivery: "prompt", text, attachments: [], markdown: false });
        submitted.resolve();
        receipts.set(turnId, "pending");
        return turnId;
      }),
    snapshot: () => Effect.succeed({ ...snapshot, streaming: state.streaming }),
    sendStep: () => state.sendStep,
    inputReceipt: (id) => Effect.succeed(receipts.get(id)),
    // Follow-up admissions still pending in Pi are the queue; X withdraws one exactly.
    pendingMessages: () =>
      Effect.succeed({
        items: submissions
          .filter(
            (input) => input.delivery === "follow-up" && receipts.get(input.turnId) === "pending",
          )
          .map((input, index) => ({
            itemId: input.turnId,
            turnId: input.turnId,
            partId: `queued-${input.turnId}`,
            lane: "follow-up" as const,
            position: index + 1,
            state: "queued" as const,
            text: input.text,
          })),
      }),
    removeQueuedMessage: (partId) =>
      Effect.sync(() => {
        receipts.set(partId.replace(/^queued-/, ""), "canceled");
        return { steering: [], followUp: [] };
      }),
    submit: (input) =>
      Effect.gen(function* () {
        if (state.beforeSubmit) yield* state.beforeSubmit;
        if (state.reject)
          return yield* new SessionRuntimeError({
            operation: "submit",
            message: "Admission rejected; retry",
          });
        if (!receipts.has(input.turnId)) {
          submissions.push(input);
          submitted.resolve();
          receipts.set(input.turnId, state.cancelOnSubmit ? "canceled" : "pending");
        }
        state.afterSubmit?.();
        return input.turnId;
      }),
    inspectSession: () =>
      state.sourceAvailable
        ? Effect.succeed(originalPage)
        : Effect.fail(
            new SessionRuntimeError({
              operation: "inspect",
              message: "Source temporarily unavailable; retry",
            }),
          ),
    publishSessionChanged: () =>
      state.publishFail
        ? Effect.fail(
            new SessionRuntimeError({
              operation: "publish",
              message: "Interrupted after durable admission",
            }),
          )
        : Effect.void,
  });
  const sessions = Layer.unwrap(
    Effect.gen(function* () {
      const handle = yield* TestHandle;
      return fakeCakeSessionRuntimes({
        acquireSession: (sessionId) =>
          Effect.sync(() => {
            acquired.push(sessionId);
            return handle;
          }),
      });
    }),
  ).pipe(Layer.provide(handles));
  const layer = Layer.mergeAll(
    projectTodoLayer(options),
    unusedMessageLookupLayer,
    storage.layer,
    fakeTaskInputStorage({ isRecipient: () => Effect.succeed(false) }),
    sessions,
  );
  return {
    runtime: ManagedRuntime.make(layer),
    layer,
    storage,
    state,
    submissions,
    submitted: Effect.promise(() => submitted.promise),
    receipts,
    acquired,
  };
}
