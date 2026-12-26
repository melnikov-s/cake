import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { chmod, mkdir, readdir, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { Effect, Layer, Stream } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionFamily } from "../../src/contracts/session-families/session-family-document";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { boardIdFor } from "../../src/domain/artifacts/messageBoards";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import * as managedWorktrees from "../../src/domain/worktrees/managedWorktrees";
import type { IntegrationHistory } from "../../src/integration-sdk";
import { makeSavedImagesLive } from "../../src/services/filesystem/SavedImages";
import { WorkspaceFiles } from "../../src/services/filesystem/WorkspaceFiles";
import { makeWorkspaceFilesLive } from "../../src/services/filesystem/WorkspaceFilesLive";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../src/services/integrations/IntegrationRegistry";
import { ProjectSessionConfiguration } from "../../src/services/project-sessions/ProjectSessionConfiguration";
import {
  ChatMemoryStorage,
  makeChatMemoryStorageLive,
} from "../../src/services/storage/ChatMemoryStorage";
import { MessageBoardStorage } from "../../src/services/storage/MessageBoardStorage";
import { makeMessageBoardStorageLive } from "../../src/services/storage/MessageBoardStorageLive";
import { ReviewStorage } from "../../src/services/storage/ReviewStorage";
import { SessionBindingStorage } from "../../src/services/storage/SessionBindingStorage";
import { SubagentCoordinatorLive } from "../../src/services/subagents/SubagentCoordinator";
import { Terminal } from "../../src/services/terminal/Terminal";
import { makeIntegrationStorageLive } from "../app/helpers/integrationStorage";
import {
  makeSubagentStorageTestLayer,
  subagentHistoryFixture,
} from "../app/helpers/subagentStorageFixture";
import { fakeApplicationState } from "../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../helpers/fakes/cakeSessionRuntimes";
import { noLinkedImages } from "../helpers/fakes/linkedImages";
import { fakeProjectAccess } from "../helpers/fakes/projectAccess";
import { fakeSessionArchiveStorage } from "../helpers/fakes/sessionArchiveStorage";
import { fakeSessionFamilyStorage } from "../helpers/fakes/sessionFamilyStorage";
import { makeTestWorktreeService, type TestWorktreeService } from "../helpers/worktree-service";

const noOpen = async () => {
  throw new Error("Cleanup must not open a session");
};
const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);

describe(
  "images that messages link to, when their checkout is deleted",
  { timeout: 30_000 },
  () => {
    let root: string;
    let project: string;
    let state: string;
    let checkout: string;
    let engine: TestWorktreeService;
    /** Pages of what each session said, newest page first. A session without any is gone. */
    let transcripts: Map<string, readonly string[]>;
    let brokenSessions: Set<string>;
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args], {
        cwd,
        encoding: "utf8",
      });

    beforeEach(async () => {
      root = await realpath(mkdtempSync(join(tmpdir(), "cake-linked-images-")));
      project = join(root, "project");
      state = join(root, "state");
      transcripts = new Map();
      brokenSessions = new Set();
      await mkdir(join(root, "sessions"), { recursive: true });
      git(root, "init", "-b", "main", project);
      await writeFile(join(project, ".gitignore"), ".visual-captures/\ntest-results/\n");
      git(project, "add", "-A");
      git(project, "commit", "-m", "base");
      engine = makeTestWorktreeService(join(root, "worktrees.json"));
      checkout = (await engine.create(project, undefined, "linked")).worktreePath;
      await engine.land(checkout, { request: { strategy: "preserve" } });
      await mkdir(join(checkout, ".visual-captures", "with space"), { recursive: true });
    }, 30_000);
    afterEach(async () => {
      await engine.dispose();
      await chmod(state, 0o700).catch(() => undefined);
      rmSync(root, { recursive: true, force: true });
    });

    const shot = async (name: string, byte: number) => {
      const path = join(checkout, ".visual-captures", name);
      await writeFile(path, Buffer.from([byte]));
      return path;
    };
    const history: IntegrationHistory = {
      inspect: async ({ nativeRef }) => page(nativeRef, 0),
      page: async ({ nativeRef }, _workingDirectory, cursor) => {
        const found = page(nativeRef, Number(cursor));
        if (!found) throw new Error("No such page");
        return found;
      },
    };
    const page = (nativeRef: string, index: number) => {
      if (brokenSessions.has(nativeRef)) throw new Error("The transcript is damaged");
      const pages = transcripts.get(nativeRef);
      const text = pages?.[index];
      if (!pages || text === undefined) return undefined;
      return {
        streaming: false,
        messages: [{ id: `${nativeRef}-${index}`, role: "assistant" as const, text }],
        ...(index + 1 < pages.length ? { historyCursor: String(index + 1) } : null),
      };
    };

    const family = (): SessionFamily => ({
      familyId: "family",
      parentSessionId: "parent",
      projectPath: project,
      workingDirectory: project,
      createdAt: "2026-01-01",
      children: [
        {
          sessionId: "worker",
          parentSessionId: "parent",
          requestId: "request",
          workingDirectory: checkout,
          createdAt: "2026-01-01",
        },
      ],
    });
    const services = () => {
      const bindings = makeIntegrationStorageLive(state).pipe(Layer.provide(platform));
      return Layer.mergeAll(
        noLinkedImages(),
        bindings,
        Layer.effect(
          IntegrationRegistry,
          Effect.gen(function* () {
            const registry = makeIntegrationRegistry({
              id: "pi",
              name: "Pi",
              open: noOpen,
              history,
            });
            yield* registry.register({ id: "other", name: "Other", open: noOpen, history });
            return registry;
          }),
        ),
        makeSavedImagesLive(join(state, "saved-images")),
        makeChatMemoryStorageLive(state),
        makeMessageBoardStorageLive(state).pipe(Layer.provide(platform)),
        Layer.mock(ReviewStorage, {
          // The side chat of the worker.
          listDiscussionRecords: (_directory, sessionId) =>
            Effect.succeed(
              sessionId === "worker"
                ? [
                    {
                      id: "thread",
                      workspacePath: checkout,
                      sessionId,
                      agentSessionId: "side-chat",
                      anchor: { view: "session", selectedText: "" },
                      status: "open",
                      createdAt: "2026-01-01",
                      updatedAt: "2026-01-01",
                      pendingComments: [],
                    } as never,
                  ]
                : [],
            ),
          agentSessionDirectory: () => join(root, "side-chats"),
          reviewContextPath: () => "",
          discussionParentContextPath: () => "",
        }),
        SubagentCoordinatorLive.pipe(
          Layer.provide(
            makeSubagentStorageTestLayer(
              [],
              [
                subagentHistoryFixture({
                  privateSessionId: "subagent",
                  parentSessionId: "elsewhere",
                  workingDirectory: checkout,
                }),
              ],
            ),
          ),
        ),
        fakeApplicationState({
          snapshot: () => ({
            ...defaultApplicationState(),
            projects: [
              { path: project, name: "Project", addedAt: "2026-01-01", lastOpenedAt: "2026-01-01" },
            ],
          }),
        }),
        Layer.succeed(ProjectSessionConfiguration, {
          agentDirectory: root,
          sessionDirectory: join(root, "sessions"),
          resolvedSessionDirectory: join(root, "resolved"),
        }),
        fakeSessionFamilyStorage({ list: () => Effect.succeed([family()]) }),
        fakeSessionArchiveStorage({ locate: () => Effect.succeed("resolved" as const) }),
        fakeCakeSessionRuntimes({
          sessionIds: ({ workingDirectory }) =>
            workingDirectory === checkout ? Stream.make("worker", "deleted") : Stream.empty,
          hasTranscript: ({ sessionId }) =>
            Effect.succeed(transcripts.has(sessionId) || brokenSessions.has(sessionId)),
        }),
        Layer.mock(Terminal, {
          runningProgramCount: () => Effect.succeed(0),
          closeWorkingDirectory: () => Effect.void,
        }),
      );
    };
    type Services = Layer.Success<ReturnType<typeof services>>;
    const run = <A, E>(effect: Effect.Effect<A, E, Services>) =>
      Effect.runPromise(effect.pipe(Effect.provide(services()), Effect.scoped));
    const cleanup = () =>
      engine.run(
        managedWorktrees
          .cleanupResolved(checkout, join(root, "sessions"))
          .pipe(Effect.provide(services()), Effect.scoped),
      );
    const read = (path: string, sessionId = "worker") =>
      Effect.runPromise(
        Effect.flatMap(WorkspaceFiles, (files) =>
          files.readImage(1, { sessionId, workspacePath: checkout, projectPath: project, path }),
        ).pipe(
          Effect.provide(
            makeWorkspaceFilesLive(root, join(root, "chats")).pipe(
              Layer.provide(
                Layer.merge(
                  fakeProjectAccess({ isAllowed: () => Effect.succeed(true) }),
                  makeSavedImagesLive(join(state, "saved-images")),
                ),
              ),
            ),
          ),
        ),
      );
    const png = (byte: number) => ({
      data: Buffer.from([byte]).toString("base64"),
      mimeType: "image/png",
    });

    it("still loads them from every conversation, and saves nothing else", async () => {
      const [absolute, older, spaced, sideChat, subagent, parent, board, chat, report, attached] =
        await Promise.all(
          [
            "absolute",
            "older",
            "with space/spaced",
            "side-chat",
            "subagent",
            "parent",
            "board",
            "chat",
            "report",
            "bound",
          ].map((name, index) => shot(`${name}.png`, index)),
        );
      const unlinked = await shot("unlinked.png", 99);
      transcripts.set("worker", [
        `![After](${absolute}) and ![gone](${join(checkout, "never-existed.png")})`,
        "![Before](.visual-captures/older.png) ![S](.visual-captures/with%20space/spaced.png)",
      ]);
      transcripts.set("side-chat", [`![Side](${sideChat})`]);
      transcripts.set("subagent", [`![Worker](${subagent})`]);
      transcripts.set("parent", [`The child made ![this](${parent})`]);
      transcripts.set("native", [`![Other agent](${attached})`]);
      await run(
        Effect.gen(function* () {
          // Run by another integration, in the same checkout.
          yield* (yield* SessionBindingStorage).bind({
            sessionId: "bound",
            integration: "other",
            nativeRef: "native",
            workingDirectory: checkout,
            sessionDirectory: join(root, "sessions"),
            createdAt: 1,
          });
          yield* (yield* MessageBoardStorage).append(boardIdFor("family"), "worker", {
            description: "Done",
            body: `![Board](${board})`,
            audience: "workgroup",
          });
          const memory = yield* ChatMemoryStorage;
          const chatId = projectChatSessionId(project);
          const subject = { _tag: "NewTopic", id: "topic-a", title: "A" } as const;
          yield* memory.startSource({
            chatId,
            sessionId: "source",
            integration: "pi",
            startedAt: 1,
            reason: "first",
          });
          yield* memory.save([
            {
              key: "one",
              chatId,
              role: "assistant",
              text: `![Chat](${chat})`,
              createdAt: 1,
              turnId: "t",
              sourceSessionId: "source",
              subject,
            } as never,
          ]);
          yield* memory.saveAgentMessages([
            {
              key: "two",
              chatId,
              direction: "received",
              agent: "cake://session/worker",
              agentTitle: "Worker",
              text: `![Report](${report})`,
              createdAt: 2,
              turnId: "t",
              sourceSessionId: "source",
              ref: "cake://session/worker?message=two",
              otherwise: subject,
            },
          ]);
        }),
      );

      await cleanup();
      expect(existsSync(checkout)).toBe(false);
      for (const [index, path] of [
        absolute,
        older,
        spaced,
        sideChat,
        subagent,
        parent,
        board,
        chat,
        report,
        attached,
      ].entries())
        expect(await read(path ?? ""), path).toEqual(png(index));
      // The links keep working as they were written.
      expect(await read(".visual-captures/older.png")).toEqual(png(1));
      expect(await read(".visual-captures/with%20space/spaced.png")).toEqual(png(2));
      expect(await read(absolute ?? "", projectChatSessionId(project))).toEqual(png(0));
      await expect(read(unlinked)).rejects.toThrow(/File not found/);
      expect(await readdir(join(state, "saved-images"))).toHaveLength(10);
    });

    it("keeps the checkout, and says why, when an image cannot be saved", async () => {
      transcripts.set("worker", [`![After](${await shot("after.png", 1)})`]);
      await mkdir(state, { recursive: true });
      await writeFile(join(state, "saved-images"), "in the way");
      await expect(cleanup()).rejects.toMatchObject({
        retentionKind: "retryable",
        message: expect.stringMatching(/could not save the images its messages link to: .*EEXIST/),
      });
      expect(existsSync(join(checkout, ".visual-captures", "after.png"))).toBe(true);
      rmSync(join(state, "saved-images"));
      await cleanup();
      expect(existsSync(checkout)).toBe(false);
    });

    it("keeps the checkout when a session's messages cannot be read", async () => {
      await shot("after.png", 1);
      brokenSessions.add("worker");
      await expect(cleanup()).rejects.toMatchObject({
        message: expect.stringContaining("The transcript is damaged"),
      });
      expect(existsSync(checkout)).toBe(true);
    });

    it("saves nothing from a checkout that stays for another reason", async () => {
      transcripts.set("worker", [`![After](${await shot("after.png", 1)})`]);
      await writeFile(join(checkout, "unsaved.ts"), "work\n");
      await expect(cleanup()).rejects.toThrow(/untracked files\): unsaved\.ts/);
      expect(existsSync(join(state, "saved-images"))).toBe(false);
    });

    it("copies what a linked symlink points to", async () => {
      const outside = join(root, "outside.png");
      await writeFile(outside, Buffer.from([7]));
      const link = join(checkout, ".visual-captures", "link.png");
      await symlink(outside, link);
      transcripts.set("worker", [`![Link](${link})`]);
      await cleanup();
      expect(await read(link)).toEqual(png(7));
      expect(existsSync(outside)).toBe(true);
    });
  },
);
