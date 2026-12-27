import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { handoffDialogue } from "../../../src/domain/project-sessions/handoffDialogue";
import type { IntegrationHistory } from "../../../src/integration-sdk";
import { IntegrationRegistry } from "../../../src/services/integrations/IntegrationRegistry";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";

const historyLayer = (history: IntegrationHistory) =>
  Layer.mergeAll(
    fakeApplicationState(),
    fakeManagedWorktrees(),
    fakeSessionFamilyStorage(),
    Layer.succeed(ProjectSessionConfiguration, {
      agentDirectory: "/agent",
      sessionDirectory: "/sessions",
      resolvedSessionDirectory: "/resolved",
    }),
    fakeSessionArchiveStorage({
      resolvedProjectEntry: (sessionId) =>
        Effect.succeed({
          version: 2 as const,
          sessionId,
          projectPath: "/project",
          projectName: "Project",
          workingDirectory: "/project",
          activeRoot: "/sessions",
          resolvedRoot: "/resolved",
          createdAt: "",
          modifiedAt: "",
        }),
    }),
    Layer.mock(IntegrationRegistry, { reader: (id) => Effect.succeed({ id, history }) }),
  );

it.effect(
  "reads overlapping pages and repeated sources once, retaining distinct messages with identical text",
  () =>
    Effect.gen(function* () {
      const result = yield* handoffDialogue(["first", "later", "first"]);
      expect(result.split("\n").slice(1)).toEqual([
        'user cake://session/first?message=a: "again"',
        'assistant cake://session/first?message=b: "answer"',
        'user cake://session/later?message=a: "again"',
        'assistant cake://session/later: "last"',
      ]);
    }).pipe(
      Effect.provide(
        historyLayer({
          async inspect({ sessionId }) {
            if (sessionId === "first")
              return {
                streaming: false,
                cursor: "older",
                messages: [
                  { id: "b", role: "assistant", text: "answer" },
                  { id: "c", role: "tool", text: "tool output" },
                ],
              };
            return {
              streaming: false,
              messages: [],
              parts: [
                {
                  kind: "text",
                  role: "user",
                  id: "a",
                  entryId: "a",
                  text: "again",
                  status: "complete",
                },
                { kind: "reasoning", id: "think", text: "private", status: "complete" },
                { kind: "text", role: "assistant", id: "d", text: "last", status: "complete" },
              ],
            };
          },
          async page() {
            return {
              streaming: false,
              messages: [
                { id: "system", role: "system", text: "system prompt" },
                { id: "a", role: "user", text: "again" },
                { id: "b", role: "assistant", text: "answer" },
              ],
            };
          },
        }),
      ),
    ),
);

it.effect(
  "bounds even one huge latest turn and names all sources for paging without filling gaps with stale text",
  () =>
    Effect.gen(function* () {
      const full = yield* handoffDialogue(["first", "later"]);
      expect(full).toContain(
        `"stale"\nuser cake://session/later?message=a: "What changed?"\nassistant cake://session/later?message=b: "${"x".repeat(100_000)}newest"`,
      );
      expect(yield* handoffDialogue(["first", "later"], full.length)).toBe(full);
      const result = yield* handoffDialogue(["first", "later"], 4_000);
      expect(result.length).toBeLessThanOrEqual(4_000);
      expect(result).toContain('user cake://session/later?message=a: "What changed?"\nassistant');
      expect(result).toContain("cake://session/first cake://session/later");
      expect(result).toContain("sessions.read {sessionId}");
      expect(result).toContain("before");
      expect(result).toContain("nextOffset");
      expect(result).not.toContain("stale");
      expect(result).toContain("assistant cake://session/later?message=b");
      expect(result).toContain("newest");
    }).pipe(
      Effect.provide(
        historyLayer({
          async inspect({ sessionId }) {
            return {
              streaming: false,
              ...(sessionId === "first" ? {} : { cursor: "question" }),
              messages: [
                {
                  id: "b",
                  role: "assistant",
                  text: sessionId === "first" ? "stale" : "x".repeat(100_000) + "newest",
                },
              ],
            };
          },
          async page() {
            return {
              streaming: false,
              messages: [{ role: "user", id: "a", text: "What changed?" }],
            };
          },
        }),
      ),
    ),
);

it.effect("still checks source availability beyond the startup budget", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(handoffDialogue(["missing", "later"], 4_000));
    expect(error.message).toContain("Session missing was not found");
  }).pipe(
    Effect.provide(
      historyLayer({
        async inspect({ sessionId }) {
          if (sessionId === "missing") return undefined;
          return {
            streaming: false,
            messages: [{ id: "b", role: "user", text: "x".repeat(100_000) }],
          };
        },
      }),
    ),
  ),
);

it.effect("fails validation rather than silently losing inaccessible older history", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(handoffDialogue(["source"]));
    expect(error.message).toContain("complete history of session source");
  }).pipe(
    Effect.provide(
      historyLayer({
        async inspect() {
          return { streaming: false, messages: [], cursor: "unavailable" };
        },
      }),
    ),
  ),
);
