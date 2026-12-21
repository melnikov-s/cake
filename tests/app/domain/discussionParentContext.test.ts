import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { describe, expect } from "vitest";
import type { ModelPreset } from "../../../src/contracts/application/application-data";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import * as discussionParentContext from "../../../src/domain/discussion-sessions/discussionParentContext";
import {
  SessionRuntimeError,
  type CakeSessionHandle,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { UnauthenticatedPiModelError } from "../../../src/contracts/pi/model-data";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakePiModels } from "../../helpers/fakes/piModels";

const target = {
  workingDirectory: "/project",
  sessionId: "parent-1",
  sessionDirectory: "/cake/sessions",
};

const text = (id: string, body: string): UiPart => ({
  id,
  kind: "text",
  role: "assistant",
  text: body,
  status: "complete",
});

const bindings = (integration?: string) =>
  Layer.mock(SessionBindingStorage, {
    get: (sessionId) =>
      Effect.succeed(
        integration && sessionId === "parent-1"
          ? {
              sessionId,
              integration,
              nativeRef: "remote-1",
              workingDirectory: target.workingDirectory,
              sessionDirectory: target.sessionDirectory,
              createdAt: 1,
            }
          : undefined,
      ),
  });

/** A parent handle exposing only what a parent-context read may use. */
const handle = (options: {
  readonly reviewParentContext?: CakeSessionHandle["reviewParentContext"];
  readonly parts?: () => ReadonlyArray<UiPart>;
}) =>
  ({
    reviewParentContext:
      options.reviewParentContext ??
      (() =>
        Effect.fail(
          new SessionRuntimeError({
            operation: "reviewParentContext",
            message: "This integration does not support reviewParentContext",
          }),
        )),
    snapshot: () =>
      Effect.succeed({
        integration: "acme",
        workspacePath: "/project",
        sessionId: "parent-1",
        sessionFile: "",
        parts: [...(options.parts?.() ?? [])],
        models: [],
        thinkingLevel: "off",
        availableThinkingLevels: [],
        streaming: false,
        diagnostics: [],
        commands: [],
        compatibility: { resources: [], diagnostics: [] },
        extensionUi: { statuses: [] },
        tree: [],
      }),
  }) as unknown as CakeSessionHandle;

const read = (acquire: Effect.Effect<CakeSessionHandle>) =>
  discussionParentContext.read({ target, acquire }).pipe(Effect.scoped);

describe("side chat parent context", () => {
  it.effect("keeps a Pi parent on its native reviewParentContext projection", () => {
    let acquired = 0;
    const context = { sessionId: "parent-1", sessionFile: "/cake/sessions/parent-1.jsonl" };
    return Effect.gen(function* () {
      const result = yield* read(
        Effect.sync(() => {
          acquired++;
          return handle({ reviewParentContext: () => Effect.succeed(context) });
        }),
      );
      expect(result).toEqual({ _tag: "PiSession", context });
      expect(acquired).toBe(1);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          bindings(undefined),
          fakeCakeSessionRuntimes({
            inspect: () => Effect.die("A Pi parent must not use cold history"),
          }),
        ),
      ),
    );
  });

  it.effect("projects a parent snapshot when the integration lacks reviewParentContext", () =>
    Effect.gen(function* () {
      const result = yield* read(Effect.succeed(handle({ parts: () => [text("a1", "Hello")] })));
      expect(result).toEqual({
        _tag: "Projected",
        transcript: { sessionId: "parent-1", integration: "acme", parts: [text("a1", "Hello")] },
      });
    }).pipe(Effect.provide(Layer.mergeAll(bindings(undefined), fakeCakeSessionRuntimes()))),
  );

  it.effect("projects an open custom-integration parent's live snapshot on every turn", () => {
    const parts: UiPart[] = [text("a1", "First answer")];
    return Effect.gen(function* () {
      const first = yield* read(Effect.die("A custom parent must not be composed"));
      parts.push(text("a2", "Second answer"));
      const second = yield* read(Effect.die("A custom parent must not be composed"));
      expect(first._tag === "Projected" && first.transcript.parts.map(({ id }) => id)).toEqual([
        "a1",
      ]);
      expect(second._tag === "Projected" && second.transcript).toEqual({
        sessionId: "parent-1",
        integration: "acme",
        parts: [text("a1", "First answer"), text("a2", "Second answer")],
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          bindings("acme"),
          fakeCakeSessionRuntimes({
            hasCurrent: () => Effect.succeed(true),
            acquireCurrent: (current) => {
              expect(current).toEqual(target);
              return Effect.succeed(handle({ parts: () => parts }));
            },
            inspect: () => Effect.die("An open parent uses its live snapshot"),
          }),
        ),
      ),
    );
  });

  it.effect("reads a closed custom-integration parent from cold history without opening it", () =>
    Effect.gen(function* () {
      const result = yield* read(Effect.die("A closed custom parent must not be opened"));
      expect(result).toEqual({
        _tag: "Projected",
        transcript: { sessionId: "parent-1", integration: "acme", parts: [text("a1", "Cold")] },
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          bindings("acme"),
          fakeCakeSessionRuntimes({
            hasCurrent: () => Effect.succeed(false),
            acquireCurrent: () => Effect.die("A closed parent has no live runtime"),
            inspect: (inspected) =>
              Effect.succeed({
                integration: "acme",
                workspacePath: inspected.workingDirectory,
                sessionId: inspected.sessionId,
                sessionFile: "",
                parts: [text("a1", "Cold")],
              }),
          }),
        ),
      ),
    ),
  );

  it.effect("falls back to cold history when the live parent closes mid-read", () =>
    Effect.gen(function* () {
      const result = yield* read(Effect.die("unused"));
      expect(result._tag === "Projected" && result.transcript.parts).toEqual([]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          bindings("acme"),
          fakeCakeSessionRuntimes({
            hasCurrent: () => Effect.succeed(true),
            acquireCurrent: () =>
              Effect.fail(
                new SessionRuntimeError({
                  operation: "acquireCurrent",
                  message: "Session parent-1 has not been assembled",
                }),
              ),
            inspect: (inspected) =>
              Effect.succeed({
                workspacePath: inspected.workingDirectory,
                sessionId: inspected.sessionId,
                sessionFile: "",
                parts: [],
              }),
          }),
        ),
      ),
    ),
  );

  it.effect("reports unavailable history as a failure the caller can skip", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(read(Effect.die("unused")));
      expect(error).toBeInstanceOf(SessionRuntimeError);
      expect(error.message).toContain("does not support cold history");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          bindings("acme"),
          fakeCakeSessionRuntimes({
            inspect: () =>
              Effect.fail(
                new SessionRuntimeError({
                  operation: "inspect",
                  message: "Integration acme does not support cold history",
                }),
              ),
          }),
        ),
      ),
    ),
  );
});

describe("local side chat model for a custom-integration parent", () => {
  const preset = (fields: Partial<ModelPreset> & Pick<ModelPreset, "id">): ModelPreset => ({
    name: "Preset",
    provider: "anthropic",
    modelId: "claude",
    thinkingLevel: "off",
    fastMode: false,
    ...fields,
  });
  const piPreset = preset({ id: "11111111-1111-4111-8111-111111111111", name: "Pi" });
  const cloudPreset = preset({
    id: "22222222-2222-4222-8222-222222222222",
    name: "Cloud",
    integration: "acme",
    provider: "acme",
    modelId: "agent",
  });
  const state = (presets: ModelPreset[], defaultModelPresetId?: string) =>
    fakeApplicationState({
      snapshot: () => ({
        ...defaultApplicationState(),
        modelPresets: presets,
        ...(defaultModelPresetId ? { defaultModelPresetId } : null),
      }),
    });

  it.effect("uses a local Pi preset even when the default is the custom integration", () =>
    Effect.gen(function* () {
      const selection = yield* discussionParentContext.localSideChatModel("acme");
      expect(selection).toMatchObject({ provider: "anthropic", modelId: "claude" });
      expect(selection.integration ?? "pi").toBe("pi");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          state([cloudPreset, piPreset], cloudPreset.id),
          fakePiModels({ resolve: (selection) => Effect.succeed(selection) }),
        ),
      ),
    ),
  );

  it.effect("explains how to proceed when no local Pi model is configured", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(discussionParentContext.localSideChatModel("acme"));
      expect(error.operation).toBe("start");
      expect(error.message).toBe(
        "Side chats run locally on Pi, and this chat runs on acme. No local Pi model preset is configured. Choose a signed-in Pi model as a default preset in Settings → Models, then try again.",
      );
    }).pipe(Effect.provide(Layer.mergeAll(state([cloudPreset], cloudPreset.id), fakePiModels()))),
  );

  it.effect("rejects a signed-out local Pi model before a thread is created", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(discussionParentContext.localSideChatModel("acme"));
      expect(error.message).toContain(
        "The local Pi model anthropic/claude is unavailable or signed out.",
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          state([piPreset], piPreset.id),
          fakePiModels({
            resolve: (selection) =>
              Effect.fail(
                new UnauthenticatedPiModelError({
                  provider: selection.provider,
                  modelId: selection.modelId,
                }),
              ),
          }),
        ),
      ),
    ),
  );
});
