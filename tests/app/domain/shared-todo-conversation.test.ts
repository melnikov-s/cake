import { Effect, Layer } from "effect";
import { expect, it } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import {
  CAKE_CHAT_SESSION_ID as global,
  SESSION_ASSISTANT_ID as companion,
  cakeChatSideChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import { ProjectTodo, emptyProjectTodos } from "../../../src/contracts/projects/project-todos";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { evidence, focus } from "../../../src/domain/cake-chats/sharedTodoConversation";
import { CakeChatConfiguration } from "../../../src/services/pi-durable/CakeChatConfiguration";
import { CakeChatDurable } from "../../../src/services/pi-durable/CakeChatDurable";
import { ProjectAccess } from "../../../src/services/projects/ProjectAccess";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";

const scope = "/fixture/owner";
const other = "/fixture/unrelated";
const project = projectChatSessionId(scope);
const otherProject = projectChatSessionId(other);
const id = "00000000-0000-4000-8000-000000000009";
const config = {
  agentDirectory: "/fixture/pi",
  location: { workingDirectory: "/fixture", sessionDirectory: "/fixture/global-chat" },
};

it("pages the same interleaved ranges in both chats and checks access for every page and recall", async () => {
  let allowed = true;
  let revokeDuringRead = false;
  let duplicate = false;
  const reads: string[] = [];
  const owned: ProjectTodo = {
    id,
    title: "Scoped work",
    description: "",
    status: "",
    state: "open",
    revision: 0,
    associations: [],
  };
  const state = {
    ...defaultApplicationState(),
    projects: [scope, other].map((path) => ({
      path,
      name: path,
      addedAt: "",
      lastOpenedAt: "",
      todos: { ...emptyProjectTodos(), items: path === scope ? [owned] : [] },
    })),
  };
  const run = <A, E>(
    operation: Effect.Effect<
      A,
      E,
      ApplicationState | ProjectAccess | CakeChatDurable | CakeChatConfiguration
    >,
  ) =>
    Effect.runPromise(
      operation.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ApplicationState, {
              snapshot: () =>
                duplicate
                  ? { ...state, cakeChatTodos: { ...emptyProjectTodos(), items: [owned] } }
                  : state,
              todoLifecycle: ApplicationState.makeTodoLifecycle(),
            }),
            Layer.mock(ProjectAccess, {
              isAllowed: (path) => Effect.succeed(path !== scope || allowed),
            }),
            Layer.succeed(CakeChatConfiguration, config),
            Layer.mock(CakeChatDurable, {
              todoRanges: (_directory, sessionId, _todo, before, limit) =>
                Effect.sync(() => {
                  reads.push(sessionId);
                  if (revokeDuringRead) allowed = false;
                  return Array.from({ length: 10 }, (_, i) => ({
                    position: {
                      timestamp: i * 2 + (sessionId === global ? 0 : 1),
                      sessionId,
                      entryId: i + 1,
                    },
                    parts: [],
                  }))
                    .filter(
                      ({ position }) =>
                        before === undefined || position.timestamp < before.timestamp,
                    )
                    .reverse()
                    .slice(0, limit);
                }),
              todoEvidence: (_directory, sessionId) =>
                Effect.sync(() => {
                  reads.push(sessionId);
                  if (revokeDuringRead) allowed = false;
                  return [
                    {
                      position: { sessionId, timestamp: sessionId === global ? 1 : 2, entryId: 1 },
                      ref: `exact:${sessionId}`,
                      role: "user",
                      text: "Work log correction: cobalt",
                    },
                  ];
                }),
            }),
          ),
        ),
      ),
    );
  const first = await run(focus(project, scope, id, config));
  expect(first).toEqual(await run(focus(global, scope, id, config)));
  expect(first.ranges.map((range) => range.position.timestamp)).toEqual([
    8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
  ]);
  const earlier = await run(focus(global, scope, id, config, first.before!));
  expect(earlier.ranges.map((range) => range.position.timestamp)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(earlier.before).toBeNull();
  expect(
    (await run(evidence(global, id, "cobalt", true)))?.evidence.map((item) => item.source),
  ).toEqual(["Project Chat"]);
  expect(
    (await run(evidence(project, id, "cobalt", true)))?.evidence.map((item) => item.source),
  ).toEqual(["Cake Chat"]);
  expect(
    (await run(evidence(project, id, "cobalt", false)))?.evidence.map((item) => item.source),
  ).toEqual(["Project Chat", "Cake Chat"]);
  expect(new Set(reads)).toEqual(new Set([global, project]));
  const beforeDenials = reads.length;
  for (const caller of [
    otherProject,
    companion,
    cakeChatSideChatSessionId(1, project),
    cakeChatSideChatSessionId(1),
  ]) {
    await expect(run(focus(caller, scope, id, config))).rejects.toThrow(/not available/);
    expect(await run(evidence(caller, id, "cobalt", false))).toBeUndefined();
  }
  await expect(run(focus(global, other, id, config))).rejects.toThrow(/not available/);
  allowed = false;
  await expect(run(focus(global, scope, id, config, first.before!))).rejects.toThrow(
    /not available/,
  );
  expect(await run(evidence(global, id, "cobalt", false))).toBeUndefined();
  expect(reads).toHaveLength(beforeDenials);

  allowed = true;
  duplicate = true;
  await expect(run(focus(project, scope, id, config))).rejects.toThrow(/not available/);
  expect(await run(evidence(global, id, "cobalt", false))).toBeUndefined();
  expect(reads).toHaveLength(beforeDenials);

  duplicate = false;
  revokeDuringRead = true;
  await expect(run(focus(project, scope, id, config))).rejects.toThrow(/not available/);
  expect(reads.length).toBeGreaterThan(beforeDenials);
  allowed = true;
  expect(await run(evidence(global, id, "cobalt", false))).toBeUndefined();
});
