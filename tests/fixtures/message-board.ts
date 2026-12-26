import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Effect, Layer } from "effect";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import * as boards from "../../src/domain/artifacts/messageBoards";
import { makeArtifactStorageLive } from "../../src/services/storage/ArtifactStorageLive";
import { makeMessageBoardStorageLive } from "../../src/services/storage/MessageBoardStorageLive";
import {
  makeSessionFamilyStorageLive,
  SessionFamilyStorage,
} from "../../src/services/storage/SessionFamilyStorage";
import { windowState } from "./window-state";

export const MESSAGE_BOARD_FIXTURE_ID = "family-board-visual-message-board-family";
export const SWITCH_BOARD_FIXTURE_ID = "family-board-visual-switch-board-family";
const MESSAGE_BOARD_FIXTURE_PARENT = "visual-workboard-member-1";
export const seedMessageBoardFixture = async (
  paths: { cakeHome: string; userData: string; project: string },
  theme: "system" | "light" | "dark" = "dark",
  options: { secondBoard?: boolean; entries?: number } = {},
) => {
  const timestamp = "2026-01-01T10:00:00.000Z";
  const childId = "visual-workboard-member-2";
  const root = join(paths.cakeHome, "state");
  const sessionDirectory = join(
    paths.cakeHome,
    "pi",
    "sessions",
    `--${resolve(paths.project)
      .replace(/^[/\\]/, "")
      .replace(/[/\\:]/g, "-")}--`,
  );
  await Promise.all([
    mkdir(root, { recursive: true }),
    mkdir(paths.project, { recursive: true }),
    mkdir(paths.userData, { recursive: true }),
    mkdir(sessionDirectory, { recursive: true }),
  ]);
  await writeFile(
    join(paths.userData, "window-state.json"),
    windowState({ project: paths.project, sessionId: MESSAGE_BOARD_FIXTURE_PARENT, theme }),
  );
  await writeFile(
    join(root, "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        { path: paths.project, name: "Workboard", addedAt: timestamp, lastOpenedAt: timestamp },
      ],
    }),
  );
  for (const [sessionId, title] of [
    [MESSAGE_BOARD_FIXTURE_PARENT, "Editor isolation"],
    [childId, "Security reviewer"],
    ...(options.secondBoard
      ? [
          ["visual-switch-member-1", "Switchboard owner"],
          ["visual-switch-member-2", "Switchboard reader"],
        ]
      : []),
  ]) {
    await writeFile(
      join(sessionDirectory, `2026-01-01T10-00-00-000Z_${sessionId}.jsonl`),
      [
        { type: "session", version: 3, id: sessionId, timestamp, cwd: paths.project },
        {
          type: "message",
          id: "user",
          parentId: null,
          timestamp,
          message: {
            role: "user",
            content: "Coordinate the implementation through the shared board.",
            timestamp: 1,
          },
        },
        { type: "session_info", id: "title", parentId: "user", timestamp, name: title },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
  }
  const artifactRoot = join(root, "artifacts");
  const services = Layer.mergeAll(
    makeArtifactStorageLive(artifactRoot),
    makeMessageBoardStorageLive(artifactRoot),
    makeSessionFamilyStorageLive(join(root, "session-families.json")),
  ).pipe(Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)));
  await Effect.runPromise(
    Effect.gen(function* () {
      const family = yield* (yield* SessionFamilyStorage).addChild({
        familyId: "visual-message-board-family",
        parentSessionId: MESSAGE_BOARD_FIXTURE_PARENT,
        parentWorkingDirectory: paths.project,
        childSessionId: childId,
        childWorkingDirectory: paths.project,
        requestId: childId,
        projectPath: paths.project,
        createdAt: timestamp,
      });
      const board = yield* boards.ensureBoard(family, "Editor isolation");
      yield* boards.append(childId, {
        description: "Editor isolation must change before integration",
        body: "The embedded editor currently shares Cake's origin.\n\n**Finding:** renderer and backend owners must coordinate distinct-origin isolation before landing.\n\nThis is coordination evidence, not user authorization.",
        audience: [MESSAGE_BOARD_FIXTURE_PARENT],
      });
      yield* boards.append(MESSAGE_BOARD_FIXTURE_PARENT, {
        audience: "workgroup",
        description: "The approved interface is ready for implementation",
        body: "The reviewed contract is now the implementation baseline. Corrections should reference the earlier entry rather than silently rewriting it.",
      });
      yield* boards.append(childId, {
        audience: "workgroup",
        description: "Focused verification unblocks the next slice",
        body: "The isolation regression passes. The implementation owner can now continue integration.",
      });
      yield* boards.recordIntake(MESSAGE_BOARD_FIXTURE_PARENT, board.lineageId, [1], "notifiedAt");
      yield* boards.recordIntake(childId, board.lineageId, [2], "readAt");
      const updates = [
        "Renderer half is finished and rebased",
        "Session cookies need a separate origin before the editor can load over a shared tunnel",
        "Question: who owns the retry when the lease expires?",
        "Lease retry stays with the backend",
      ];
      for (let index = 0; index < (options.entries ?? 0); index += 1)
        yield* boards.append(index % 2 ? MESSAGE_BOARD_FIXTURE_PARENT : childId, {
          audience: index % 3 === 2 ? [MESSAGE_BOARD_FIXTURE_PARENT] : "workgroup",
          description: updates[index % updates.length]!,
          body: "The focused checks passed on the committed changes.",
          ...(index % 4 === 1 ? { topic: "shared-tunnel" } : null),
        });
      if (options.secondBoard) {
        const secondFamily = yield* (yield* SessionFamilyStorage).addChild({
          familyId: "visual-switch-board-family",
          parentSessionId: "visual-switch-member-1",
          parentWorkingDirectory: paths.project,
          childSessionId: "visual-switch-member-2",
          childWorkingDirectory: paths.project,
          requestId: "visual-switch-member-2",
          projectPath: paths.project,
          createdAt: timestamp,
        });
        yield* boards.ensureBoard(secondFamily, "Switchboard");
        yield* boards.append("visual-switch-member-2", {
          audience: "workgroup",
          description: "Switchboard finding",
          body: "Independent board evidence",
        });
      }
    }).pipe(Effect.provide(services)),
  );
};
