import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { WorkspaceFiles } from "../../../../src/services/filesystem/WorkspaceFiles";
import { makeWorkspaceFilesLive } from "../../../../src/services/filesystem/WorkspaceFilesLive";
import type { WorkspaceFileError } from "../../../../src/contracts/filesystem/workspace-files-errors";
import type { EditorLocation } from "../../../../src/contracts/editor/editor-location";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import {
  cakeChatScratchDirectory,
  cakeChatSessionDirectory,
} from "../../../../src/services/cake-chats/cake-chat-directories";
import { fakeSavedImages } from "../../../helpers/fakes/linkedImages";
import { fakeProjectAccess } from "../../../helpers/fakes/projectAccess";

const withFiles = (test: (root: string) => Effect.Effect<void, WorkspaceFileError>) =>
  Effect.acquireUseRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-file-routing-"))),
    test,
    (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
  );

describe("file location routing", () => {
  it.effect(
    "uses actual selected containment, origins and symlinks rather than project/worktree association or prefixes",
    () =>
      withFiles((root) =>
        Effect.gen(function* () {
          const project = join(root, "project");
          const sibling = join(root, "project-sibling");
          const worktree = join(root, "managed-worktree");
          const nestedWorktree = join(project, "nested-worktree");
          for (const directory of [project, sibling, worktree, nestedWorktree]) {
            yield* Effect.promise(() => mkdir(directory, { recursive: true }));
            yield* Effect.promise(() => writeFile(join(directory, "file.txt"), directory));
          }
          yield* Effect.promise(() => writeFile(join(project, "..notes"), "notes"));
          yield* Effect.promise(() => symlink(sibling, join(project, "outside")));
          yield* Effect.promise(() => symlink(project, join(sibling, "inside")));
          yield* Effect.promise(() => symlink(project, join(root, "project-alias")));
          const range = { start: { line: 1, column: 2 }, end: { line: 3, column: 4 } };
          const files = yield* WorkspaceFiles;
          const route = (
            selected: string,
            origin: string,
            path: string,
            kind: EditorLocation["kind"] = "working-directory",
          ) =>
            files.prepareFileLocation(1, {
              workspacePath: selected,
              originatingDirectory: origin,
              location: { kind, path, view: "changes", base: "HEAD~1", side: "before", range },
            });
          for (const path of [
            "file.txt",
            "..notes",
            "outside/../file.txt",
            join(project, "file.txt"),
          ]) {
            const result = yield* route(project, project, path);
            expect(result).toMatchObject({
              viewer: "vscode",
              location: {
                kind: "working-directory",
                range,
                view: "changes",
                base: "HEAD~1",
                side: "before",
              },
            });
          }
          expect(yield* route(project, sibling, "inside/file.txt")).toMatchObject({
            viewer: "vscode",
            location: { path: "file.txt" },
          });
          expect(yield* route(join(root, "project-alias"), project, "file.txt")).toMatchObject({
            viewer: "vscode",
          });
          expect(yield* route(project, project, "nested-worktree/file.txt")).toMatchObject({
            viewer: "vscode",
          });
          for (const [origin, path, kind] of [
            [project, "../project-sibling/file.txt", "working-directory"],
            [project, "outside/file.txt", "working-directory"],
            [sibling, "file.txt", "working-directory"],
            [worktree, "file.txt", "working-directory"],
            [project, join(sibling, "file.txt"), "absolute-file"],
          ] as const) {
            expect(yield* route(project, origin, path, kind)).toMatchObject({
              viewer: "text",
              content: origin === worktree ? worktree : sibling,
            });
          }
          expect(
            yield* files.prepareFileLocation(1, {
              originatingDirectory: project,
              location: { kind: "working-directory", path: "file.txt" },
            }),
          ).toMatchObject({ viewer: "text", content: project });
          // The same worktree file becomes an editor target only when contained in the selected root.
          expect(yield* route(worktree, worktree, "file.txt")).toMatchObject({
            viewer: "vscode",
            location: { path: "file.txt" },
          });
          expect(yield* route(sibling, project, "file.txt")).toMatchObject({
            viewer: "text",
            content: project,
          });
          expect(
            yield* route(project, project, relative(project, join(sibling, "file.txt"))),
          ).toMatchObject({
            path: yield* Effect.promise(() => realpath(join(sibling, "file.txt"))),
          });
        }).pipe(
          Effect.provide(
            makeWorkspaceFilesLive("/agent", "/cake-chat").pipe(
              Layer.provide(
                Layer.merge(
                  fakeProjectAccess({
                    isAllowed: () => Effect.succeed(true),
                  }),
                  fakeSavedImages(),
                ),
              ),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "routes deleted workspace files to revision diffs without admitting missing ordinary or external files",
    () =>
      withFiles((root) =>
        Effect.gen(function* () {
          const project = join(root, "project");
          const outside = join(root, "outside");
          yield* Effect.promise(() => mkdir(project));
          yield* Effect.promise(() => mkdir(outside));
          yield* Effect.promise(() => symlink(outside, join(project, "escape")));
          yield* Effect.promise(() => symlink(join(outside, "missing"), join(project, "dangling")));
          const files = yield* WorkspaceFiles;
          for (const path of ["deleted.ts", "removed/directory/file.ts"]) {
            expect(
              yield* files.prepareFileLocation(1, {
                workspacePath: project,
                originatingDirectory: project,
                location: {
                  kind: "working-directory",
                  path,
                  view: "changes",
                  base: "creation-sha",
                },
              }),
            ).toMatchObject({
              viewer: "vscode",
              location: { path, base: "creation-sha", view: "changes" },
            });
          }
          for (const path of [
            "deleted.ts",
            "escape/missing.ts",
            "dangling/file.ts",
            "../outside/missing.ts",
          ]) {
            const result = yield* Effect.result(
              files.prepareFileLocation(1, {
                workspacePath: project,
                originatingDirectory: project,
                location: {
                  kind: "working-directory",
                  path,
                  ...(path === "deleted.ts" ? {} : { view: "changes" as const }),
                },
              }),
            );
            expect(result._tag).toBe("Failure");
          }
        }).pipe(
          Effect.provide(
            makeWorkspaceFilesLive("/agent", "/cake-chat").pipe(
              Layer.provide(
                Layer.merge(
                  fakeProjectAccess({ isAllowed: () => Effect.succeed(true) }),
                  fakeSavedImages(),
                ),
              ),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "opens text files anywhere on the host, hands over what Cake can't show and rejects unavailable targets",
    () =>
      withFiles((root) =>
        Effect.gen(function* () {
          const project = join(root, "project");
          const external = join(root, "allowed");
          yield* Effect.promise(() => mkdir(project));
          yield* Effect.promise(() => mkdir(external));
          yield* Effect.promise(() => writeFile(join(root, "notes"), "outside every project"));
          yield* Effect.promise(() => symlink(join(root, "notes"), join(external, "escape")));
          yield* Effect.promise(() => writeFile(join(external, "binary"), Buffer.from([0, 1, 2])));
          yield* Effect.promise(() => writeFile(join(external, "invalid"), Buffer.from([255])));
          yield* Effect.promise(() => writeFile(join(external, "large"), "a".repeat(2_000_001)));
          const files = yield* WorkspaceFiles;
          for (const [path, kind] of [
            ["../notes", "working-directory"],
            ["../allowed/escape", "working-directory"],
            [join(root, "notes"), "absolute-file"],
          ] as const) {
            expect(
              yield* files.prepareFileLocation(1, {
                workspacePath: project,
                originatingDirectory: project,
                location: { kind, path },
              }),
              path,
            ).toMatchObject({ viewer: "text", content: "outside every project" });
          }
          yield* Effect.promise(() => writeFile(join(root, "shot.png"), Buffer.from([1, 2, 3])));
          yield* Effect.promise(() => writeFile(join(project, "inside.png"), Buffer.from([1])));
          expect(
            yield* files.prepareFileLocation(1, {
              workspacePath: project,
              originatingDirectory: project,
              location: { kind: "absolute-file", path: join(root, "shot.png") },
            }),
          ).toMatchObject({ viewer: "image", data: "AQID", mimeType: "image/png" });
          expect(
            yield* files.prepareFileLocation(1, {
              workspacePath: project,
              originatingDirectory: project,
              location: { kind: "working-directory", path: "inside.png" },
            }),
          ).toMatchObject({ viewer: "vscode", location: { path: "inside.png" } });
          const link = (path: string) =>
            files.prepareFileLocation(1, {
              workspacePath: project,
              originatingDirectory: project,
              location: { kind: "working-directory", path },
            });
          for (const path of ["../allowed/binary", "../allowed/invalid", "../allowed/large"])
            expect(yield* link(path), path).toMatchObject({ viewer: "external", folder: false });
          expect(yield* link("../allowed")).toMatchObject({ viewer: "external", folder: true });
          yield* Effect.promise(() => writeFile(join(external, "private"), "secret"));
          yield* Effect.promise(() => chmod(join(external, "private"), 0o000));
          for (const path of ["../allowed/missing", "../allowed/private"])
            expect((yield* Effect.result(link(path)))._tag, path).toBe("Failure");
          for (const request of [
            { workspacePath: root, originatingDirectory: project },
            { workspacePath: project, originatingDirectory: root },
          ]) {
            const result = yield* Effect.result(
              files.prepareFileLocation(1, {
                ...request,
                location: { kind: "working-directory", path: "notes" },
              }),
            );
            expect(result).toMatchObject({
              _tag: "Failure",
              failure: { operation: "authorizeWorkingDirectory" },
            });
          }
        }).pipe(
          Effect.provide(
            makeWorkspaceFilesLive("/agent", "/cake-chat").pipe(
              Layer.provide(
                Layer.merge(
                  fakeProjectAccess({
                    isAllowed: (path) =>
                      Effect.succeed(
                        path === join(root, "project") || path === join(root, "allowed"),
                      ),
                  }),
                  fakeSavedImages(),
                ),
              ),
            ),
          ),
        ),
      ),
  );

  it.effect("plays media by its content and leaves VS Code what it can show", () =>
    withFiles((root) =>
      Effect.gen(function* () {
        const project = join(root, "project");
        yield* Effect.promise(() => mkdir(project));
        const box = (brand: string) =>
          Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}\0\0\0\0`)]);
        const wav = Buffer.from("RIFF\x24\0\0\0WAVEfmt \x10\0\0\0", "latin1");
        const webm = Buffer.from("\x1a\x45\xdf\xa3\x01\0\0\0\x42\x82\x84webm", "latin1");
        const matroska = Buffer.from("\x1a\x45\xdf\xa3\x01\0\x42\x82\x88matroska", "latin1");
        const mp3 = Buffer.from([0xff, 0xfb, 0x90, 0, 0, 0]);
        const contents: Record<string, Buffer | string> = {
          "before.wav": wav,
          "no-extension": wav,
          "song.mp3": mp3,
          "song.m4a": box("M4A "),
          "clip.mp4": box("isom"),
          "clip.mov": box("qt  "),
          "clip.webm": webm,
          "clip.mkv": matroska,
          "photo.heic": box("heic"),
          "not-a-song.bin": mp3,
          "paper.pdf": "%PDF-1.7\nplain text",
          "ID3.md": "ID3 tags explained",
          "notes.txt": "notes",
          "icon.ico": Buffer.from([0, 0, 1, 0]),
          "utf16.txt": Buffer.from("\ufeffhi", "utf16le"),
        };
        for (const directory of [root, project])
          for (const [name, content] of Object.entries(contents))
            yield* Effect.promise(() => writeFile(join(directory, name), content));
        const files = yield* WorkspaceFiles;
        const shown = Effect.fnUntraced(function* (directory: string, view?: "changes") {
          const result: Record<string, string> = {};
          for (const path of Object.keys(contents)) {
            const prepared = yield* files.prepareFileLocation(1, {
              workspacePath: project,
              originatingDirectory: directory,
              location: { kind: "working-directory", path, ...(view ? { view } : null) },
            });
            result[path] = prepared.viewer === "media" ? prepared.mediaType : prepared.viewer;
          }
          return result;
        });
        const media = {
          "before.wav": "audio",
          "no-extension": "audio",
          "song.mp3": "audio",
          "song.m4a": "audio",
          "clip.mp4": "video",
          "clip.mov": "video",
          "clip.webm": "video",
          "clip.mkv": "external",
          "photo.heic": "external",
          "not-a-song.bin": "external",
          "paper.pdf": "external",
        };
        expect(yield* shown(root)).toEqual({
          ...media,
          "ID3.md": "text",
          "notes.txt": "text",
          "icon.ico": "external",
          "utf16.txt": "external",
        });
        expect(yield* shown(project)).toEqual({
          ...media,
          "ID3.md": "vscode",
          "notes.txt": "vscode",
          "icon.ico": "vscode",
          "utf16.txt": "vscode",
        });
        // A diff belongs to VS Code whatever the file is.
        expect(new Set(Object.values(yield* shown(project, "changes")))).toEqual(
          new Set(["vscode"]),
        );
      }).pipe(
        Effect.provide(
          makeWorkspaceFilesLive("/agent", "/cake-chat").pipe(
            Layer.provide(
              Layer.merge(
                fakeProjectAccess({ isAllowed: () => Effect.succeed(true) }),
                fakeSavedImages(),
              ),
            ),
          ),
        ),
      ),
    ),
  );

  it.effect(
    "opens a Cake Chat's relative links from its scratch directory, then its project, naming misses",
    () =>
      withFiles((root) =>
        Effect.gen(function* () {
          const globalChat = join(root, "global-chat");
          const project = join(root, "project");
          const chatId = projectChatSessionId(project);
          const scratch = cakeChatScratchDirectory(cakeChatSessionDirectory(globalChat, chatId)!);
          for (const directory of [join(scratch, "pgj"), join(project, "src")])
            yield* Effect.promise(() => mkdir(directory, { recursive: true }));
          yield* Effect.promise(() => writeFile(join(scratch, "pgj", "notes.md"), "scratch notes"));
          yield* Effect.promise(() => writeFile(join(project, "src", "app.ts"), "app"));
          const files = yield* WorkspaceFiles;
          const route = (path: string) =>
            files.prepareFileLocation(1, {
              workspacePath: project,
              originatingDirectory: project,
              sessionId: chatId,
              location: { kind: "working-directory", path },
            });
          expect(yield* route("pgj/notes.md")).toMatchObject({
            viewer: "text",
            content: "scratch notes",
          });
          expect(yield* route("src/app.ts")).toMatchObject({
            viewer: "vscode",
            location: { path: "src/app.ts" },
          });
          // The origin is canonicalized first; the scratch candidate is tried as derived.
          const canonicalProject = yield* Effect.promise(() => realpath(project));
          const failure = yield* Effect.result(route("pgj/missing.md"));
          expect(failure).toMatchObject({
            _tag: "Failure",
            failure: {
              message: `File not found. Tried:\n${join(scratch, "pgj", "missing.md")}\n${join(canonicalProject, "pgj", "missing.md")}`,
            },
          });
        }).pipe(
          Effect.provide(
            makeWorkspaceFilesLive("/agent", join(root, "global-chat")).pipe(
              Layer.provide(
                Layer.merge(
                  fakeProjectAccess({ isAllowed: () => Effect.succeed(true) }),
                  fakeSavedImages(),
                ),
              ),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "resolves cwd- and repository-relative links from a repository subdirectory without doubling it",
    () =>
      withFiles((root) =>
        Effect.gen(function* () {
          // The checkout is the repository root; the session works in a subdirectory.
          const checkout = join(root, "site-fetch-audit-4fc366", "src");
          const session = join(checkout, "system", "self-healing");
          yield* Effect.promise(() => mkdir(join(checkout, ".git"), { recursive: true }));
          yield* Effect.promise(() => mkdir(join(session, "app", "tests"), { recursive: true }));
          yield* Effect.promise(() => mkdir(join(checkout, "docs"), { recursive: true }));
          yield* Effect.promise(() =>
            writeFile(join(session, "app", "tests", "site-directory.test.ts"), "test"),
          );
          yield* Effect.promise(() => writeFile(join(checkout, "docs", "root.md"), "root notes"));
          const files = yield* WorkspaceFiles;
          const route = (path: string, view?: "changes") =>
            files.prepareFileLocation(1, {
              workspacePath: session,
              originatingDirectory: session,
              location: {
                kind: "working-directory",
                path,
                ...(view ? { view, side: "before" as const } : null),
              },
            });
          for (const view of [undefined, "changes"] as const) {
            for (const path of [
              "app/tests/site-directory.test.ts",
              "system/self-healing/app/tests/site-directory.test.ts",
            ])
              expect(yield* route(path, view)).toMatchObject({
                viewer: "vscode",
                location: { path: "app/tests/site-directory.test.ts" },
              });
          }
          // A deleted file in the changes view keeps revision navigation, still undoubled.
          expect(
            yield* route("system/self-healing/app/tests/deleted.test.ts", "changes"),
          ).toMatchObject({ viewer: "vscode", location: { path: "app/tests/deleted.test.ts" } });
          expect(yield* route("app/tests/deleted.test.ts", "changes")).toMatchObject({
            viewer: "vscode",
            location: { path: "app/tests/deleted.test.ts" },
          });
          // Repository files outside the session open read-only rather than failing.
          expect(yield* route("docs/root.md")).toMatchObject({
            viewer: "text",
            content: "root notes",
          });
        }).pipe(
          Effect.provide(
            makeWorkspaceFilesLive("/agent", join(root, "global-chat")).pipe(
              Layer.provide(
                Layer.merge(
                  fakeProjectAccess({ isAllowed: () => Effect.succeed(true) }),
                  fakeSavedImages(),
                ),
              ),
            ),
          ),
        ),
      ),
  );
});
