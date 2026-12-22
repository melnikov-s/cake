import { Effect, Layer } from "effect";
import { expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  accessibleTopicSessions,
  readProjectTopicSource,
} from "../../../src/domain/cake-chats/projectTopicSources";
import { findLocation } from "../../../src/domain/project-sessions/projectSessionMetadata";
import { readTopicDialogue } from "../../../src/services/pi/PiMessageHistory";
import { topicDialoguePage } from "../../../src/services/pi/runtime/topic-dialogue";
import { ProjectAccess } from "../../../src/services/projects/ProjectAccess";
import { ManagedWorktrees } from "../../../src/services/worktrees/ManagedWorktrees";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { SessionArchiveStorage } from "../../../src/services/storage/SessionArchiveStorage";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { SubagentStorage } from "../../../src/services/storage/SubagentStorage";
import { TaskInputStorage } from "../../../src/services/storage/TaskInputStorage";

vi.mock(import("../../../src/domain/project-sessions/projectSessionMetadata"), () => ({
  findLocation: vi.fn(),
}));
vi.mock(import("../../../src/services/pi/PiMessageHistory"), () => ({
  readTopicDialogue: vi.fn(),
}));

it("checks project ownership, registration and task input protection before exposing linked session identities or contents", async () => {
  const projectPath = "/project";
  const location = {
    projectPath,
    projectName: "Project",
    workingDirectory: "/managed-checkout",
    sessionDirectory: "/sessions",
    resolvedSessionDirectory: "/archive",
  };
  vi.mocked(findLocation).mockImplementation(({ sessionId }) =>
    Effect.succeed({
      ...location,
      projectPath: sessionId === "foreign" ? "/elsewhere" : projectPath,
    }),
  );
  vi.mocked(readTopicDialogue).mockReturnValue(
    Effect.succeed({
      role: "assistant",
      position: 1,
      timestamp: "",
      ...topicDialoguePage("Exact visible evidence", 0, 40),
    }),
  );
  let allowed = true;
  const protectedSessions = new Set(["protected"]);
  const authority = Layer.mergeAll(
    // The location stub stands in for these location-discovery dependencies.
    Layer.mock(ManagedWorktrees, {}),
    Layer.succeed(ProjectSessionConfiguration, {
      agentDirectory: "/agent",
      sessionDirectory: location.sessionDirectory,
      resolvedSessionDirectory: location.resolvedSessionDirectory,
    }),
    Layer.mock(SessionArchiveStorage, {}),
    Layer.mock(ApplicationState, {
      todoLifecycle: ApplicationState.makeTodoLifecycle(),
      snapshot: () => ({
        ...defaultApplicationState(),
        projects: [{ path: projectPath, name: "Project", addedAt: "", lastOpenedAt: "" }],
      }),
    }),
    Layer.mock(ProjectAccess, { isAllowed: () => Effect.succeed(allowed) }),
    Layer.mock(SubagentStorage, {
      list: () => Effect.succeed([]),
      history: {
        list: () => Effect.succeed([]),
        get: () => Effect.succeed(undefined),
        update: () => Effect.void,
        remove: () => Effect.void,
      },
    }),
    Layer.mock(TaskInputStorage, {
      recipients: () => Effect.succeed(protectedSessions),
      isRecipient: (id) => Effect.succeed(protectedSessions.has(id)),
    }),
    Layer.mock(SessionFamilyStorage, {
      state: () =>
        Effect.succeed({
          families: [],
          turns: [],
          spawnedSessions: [],
          sessionParents: [
            { kind: "side-chat", parentSessionId: "same-project", sessionId: "private-discussion" },
          ],
        }),
    }),
  );
  const candidateIds = [
    "same-project",
    "foreign",
    "protected",
    "private-discussion",
    CAKE_CHAT_SESSION_ID,
    cakeChatSideChatSessionId(4),
  ];
  const access = () =>
    Effect.runPromise(
      accessibleTopicSessions(projectPath, candidateIds).pipe(Effect.provide(authority)),
    );
  expect(await access()).toEqual(["same-project"]);
  expect(
    vi
      .mocked(findLocation)
      .mock.calls.map(([target]) => target.sessionId)
      .sort(),
  ).toEqual(["foreign", "same-project"]);
  const source = { sessionId: "same-project", entryId: "id" };
  const read = () =>
    Effect.runPromise(
      readProjectTopicSource(projectPath, source, 0, 40).pipe(Effect.provide(authority)),
    );
  expect(await read()).toMatchObject({ text: "Exact visible evidence" });
  expect(readTopicDialogue).toHaveBeenCalledTimes(1);

  protectedSessions.add(source.sessionId);
  expect(await read()).toBeUndefined();
  expect(await access()).toEqual([]);
  expect(readTopicDialogue).toHaveBeenCalledTimes(1);
  allowed = false;
  vi.mocked(findLocation).mockClear();
  expect(await access()).toEqual([]);
  expect(findLocation).not.toHaveBeenCalled();
});
