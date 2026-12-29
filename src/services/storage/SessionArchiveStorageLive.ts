import { createHash } from "node:crypto";
import { lstat, stat } from "node:fs/promises";
import {
  Cache,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  RcMap,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import {
  findSessionFilesByIds,
  findSessionFileById,
  findSessionFileMetadataById,
  fileVersions,
  makeSessionRouter,
  sessionDirectoryPath,
  sessionDirectoryVersion,
  sessionRouting,
  streamSessionFiles,
} from "./session-files";
import { makeSessionDirectoryIndexCache } from "./session-routing-index-cache";
import {
  SessionArchiveStorage,
  SessionResolutionIndex,
  SessionArchiveStorageError,
  ProjectSessionArchiveMetadata,
  type ProjectSessionArchiveContext,
  type ProjectSessionArchiveMigrationSource,
  type SessionArchiveLocation,
} from "./SessionArchiveStorage";
import { piSessionFileMatchesWorkingDirectory } from "../pi/PiPaths";
import { sessionTitleFromFile } from "../pi/runtime/session-title";
import { SessionBindingStorage, type SessionBinding } from "./SessionBindingStorage";
import { SessionCardStorage } from "./SessionCardStorage";
import { atomicWriteFile } from "./internal/atomicFile";

const archiveError = (operation: string, sessionId: string, cause: unknown) =>
  new SessionArchiveStorageError({
    operation,
    sessionId,
    message: cause instanceof Error ? cause.message : String(cause),
  });

const ProjectSessionArchiveLocator = Schema.Struct({
  version: Schema.Literal(1),
  projectPath: Schema.String,
});

const ProjectSessionArchiveMigration = Schema.Struct({
  version: Schema.Literal(1),
  projectPath: Schema.String,
});

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

// Version 1 could retain pre-Cake Pi roots even after transcripts moved into Cake home.
const ProjectSessionArchiveMetadataV1 = Schema.Struct({
  ...ProjectSessionArchiveMetadata.fields,
  version: Schema.Literal(1),
});
const StoredProjectSessionArchiveMetadata = Schema.Union([
  ProjectSessionArchiveMetadata,
  ProjectSessionArchiveMetadataV1,
]);

export const makeSessionArchiveStorageLive = (
  archiveMetadataRoot: string,
  projectSessionRoots: Pick<SessionArchiveLocation, "activeRoot" | "resolvedRoot">,
) =>
  Layer.effect(
    SessionArchiveStorage,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const bindings = yield* Effect.serviceOption(SessionBindingStorage);
      const cards = yield* Effect.serviceOption(SessionCardStorage);
      // Only Pi uses the legacy file namespace. Other integrations retain
      // ownership of history even while removed or disconnected.
      const privateBinding = Effect.fn("SessionArchiveStorage.privateBinding")(function* (
        sessionId: string,
        routing = false,
      ) {
        if (Option.isNone(bindings)) return undefined;
        const binding = yield* bindings.value
          .get(sessionId)
          .pipe(Effect.mapError((cause) => archiveError("binding", sessionId, cause)));
        return binding?.integration === "pi" &&
          !binding.awaitingTranscript &&
          !(routing && binding.handoffFrom)
          ? undefined
          : binding;
      });
      const matchesLocation = (binding: SessionBinding, location: SessionArchiveLocation) =>
        !binding.deleted &&
        binding.workingDirectory === location.cwd &&
        binding.sessionDirectory === location.activeRoot;
      const bindingSummary = (binding: SessionBinding) => ({
        id: binding.sessionId,
        integration: binding.integration,
        title: binding.name ?? binding.fallbackTitle ?? binding.sessionId,
        created: new Date(binding.createdAt).toISOString(),
        modified: new Date(binding.modifiedAt ?? binding.createdAt).toISOString(),
        messageCount: binding.messageCount ?? 0,
        resolved: true,
      });
      const updates = yield* RcMap.make({ lookup: () => Semaphore.make(1) });
      // Backend-owned metadata. Serialize read/merge/write across directories;
      // publish only after the atomic metadata replacement commits.
      const indexUpdates = yield* Semaphore.make(1);
      const indexPath = path.join(archiveMetadataRoot, "resolution.json");

      const projectDirectory = (projectPath: string) =>
        path.join(archiveMetadataRoot, "projects", digest(projectPath));
      const projectEntryPath = (projectPath: string, sessionId: string) =>
        path.join(projectDirectory(projectPath), `${digest(sessionId)}.json`);
      const projectMigrationPath = (projectPath: string) =>
        path.join(archiveMetadataRoot, "migrations", `${digest(projectPath)}.project-archives-v2`);
      const locatorPath = (sessionId: string) =>
        path.join(
          archiveMetadataRoot,
          "sessions",
          digest(sessionId).slice(0, 2),
          `${digest(sessionId)}.json`,
        );

      const withUpdateLock = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
        Effect.acquireUseRelease(
          Scope.make(),
          (leaseScope) =>
            RcMap.get(updates, key).pipe(
              Effect.provideService(Scope.Scope, leaseScope),
              Effect.flatMap((lock) => lock.withPermits(1)(effect)),
            ),
          (leaseScope) => Scope.close(leaseScope, Exit.void),
        );

      const readDocument = Effect.fn("SessionArchiveStorage.readDocument")(function* <
        S extends Schema.ConstraintDecoder<unknown>,
      >(operation: string, sessionId: string, documentPath: string, schema: S) {
        const exists = yield* fileSystem
          .exists(documentPath)
          .pipe(Effect.mapError((cause) => archiveError(operation, sessionId, cause)));
        if (!exists) return undefined;
        const text = yield* fileSystem
          .readFileString(documentPath)
          .pipe(Effect.mapError((cause) => archiveError(operation, sessionId, cause)));
        const parsed: unknown = yield* Effect.try({
          try: () => JSON.parse(text),
          catch: (cause) => archiveError(operation, sessionId, cause),
        });
        return yield* Schema.decodeUnknownEffect(schema)(parsed).pipe(
          Effect.mapError((cause) => archiveError(operation, sessionId, cause)),
        );
      });

      const readProjectEntry = Effect.fn("SessionArchiveStorage.readProjectEntry")(function* (
        operation: string,
        sessionId: string,
      ) {
        const locator = yield* readDocument(
          operation,
          sessionId,
          locatorPath(sessionId),
          ProjectSessionArchiveLocator,
        );
        if (!locator) return undefined;
        const entryPath = projectEntryPath(locator.projectPath, sessionId);
        const stored = yield* readDocument(
          operation,
          sessionId,
          entryPath,
          StoredProjectSessionArchiveMetadata,
        );
        const entry =
          stored?.version === 1
            ? ProjectSessionArchiveMetadata.make({ ...stored, ...projectSessionRoots, version: 2 })
            : stored;
        if (entry?.sessionId !== sessionId)
          return yield* archiveError(
            operation,
            sessionId,
            new Error("Project archive identity mismatch"),
          );
        if (stored?.version === 1) {
          if (
            stored.activeRoot !== entry.activeRoot ||
            stored.resolvedRoot !== entry.resolvedRoot
          ) {
            const currentLocation = {
              cwd: entry.workingDirectory,
              activeRoot: entry.activeRoot,
              resolvedRoot: entry.resolvedRoot,
            };
            const currentArchive = yield* findAt(sessionId, currentLocation, true).pipe(
              Effect.mapError((cause) => archiveError(operation, sessionId, cause)),
            );
            const currentResolved = (yield* readResolvedIds(currentLocation)).has(sessionId);
            const currentTranscript = currentResolved
              ? yield* findAt(sessionId, currentLocation, false).pipe(
                  Effect.mapError((cause) => archiveError(operation, sessionId, cause)),
                )
              : undefined;
            if (!currentArchive && !currentTranscript) {
              // Archives that were not already relocated must move with their index.
              // Never repurpose a legacy active copy as the archived authority.
              const legacy = yield* findAt(
                sessionId,
                {
                  cwd: stored.workingDirectory,
                  activeRoot: stored.activeRoot,
                  resolvedRoot: stored.resolvedRoot,
                },
                true,
              ).pipe(Effect.mapError((cause) => archiveError(operation, sessionId, cause)));
              if (!legacy)
                return yield* archiveError(
                  operation,
                  sessionId,
                  new Error(
                    `Cannot migrate archive ${sessionId}: the archived transcript is missing`,
                  ),
                );
              const destinationDirectory = sessionDirectoryPath({
                workingDirectory: entry.workingDirectory,
                root: entry.resolvedRoot,
              });
              yield* fileSystem
                .makeDirectory(destinationDirectory, { recursive: true, mode: 0o700 })
                .pipe(Effect.mapError((cause) => archiveError(operation, sessionId, cause)));
              yield* fileSystem
                .rename(legacy, path.join(destinationDirectory, path.basename(legacy)))
                .pipe(
                  // V1 root rebinding is the one remaining writer to a legacy
                  // namespace. Reopen its success marker along with the move.
                  Effect.andThen(
                    Cache.invalidate(migratedLocations, migrationKey(currentLocation)),
                  ),
                  Effect.uninterruptible,
                  Effect.mapError((cause) => archiveError(operation, sessionId, cause)),
                );
            }
          }
          const encoded = yield* Schema.encodeEffect(ProjectSessionArchiveMetadata)(entry).pipe(
            Effect.mapError((cause) => archiveError(operation, sessionId, cause)),
          );
          // The caller holds the session's update lock. Already-relocated transcripts
          // and legacy active copies remain untouched.
          yield* atomicWriteFile(
            fileSystem,
            path,
            entryPath,
            `${JSON.stringify(encoded)}\n`,
            (_stage, cause) => archiveError(operation, sessionId, cause),
          );
        }
        return entry;
      });

      const writeProjectEntryUnlocked = Effect.fn(
        "SessionArchiveStorage.writeProjectEntryUnlocked",
      )(function* (operation: string, entry: ProjectSessionArchiveMetadata) {
        const encodedEntry = yield* Schema.encodeEffect(ProjectSessionArchiveMetadata)(entry).pipe(
          Effect.mapError((cause) => archiveError(operation, entry.sessionId, cause)),
        );
        const encodedLocator = yield* Schema.encodeEffect(ProjectSessionArchiveLocator)({
          version: 1,
          projectPath: entry.projectPath,
        }).pipe(Effect.mapError((cause) => archiveError(operation, entry.sessionId, cause)));
        yield* atomicWriteFile(
          fileSystem,
          path,
          projectEntryPath(entry.projectPath, entry.sessionId),
          `${JSON.stringify(encodedEntry, null, 2)}\n`,
          (_stage, cause) => archiveError(operation, entry.sessionId, cause),
        );
        yield* atomicWriteFile(
          fileSystem,
          path,
          locatorPath(entry.sessionId),
          `${JSON.stringify(encodedLocator, null, 2)}\n`,
          (_stage, cause) => archiveError(operation, entry.sessionId, cause),
        );
      });

      const writeProjectEntry = Effect.fn("SessionArchiveStorage.writeProjectEntry")(
        (operation: string, entry: ProjectSessionArchiveMetadata) =>
          withUpdateLock(locatorPath(entry.sessionId), writeProjectEntryUnlocked(operation, entry)),
      );

      const removeProjectEntryUnlocked = Effect.fn(
        "SessionArchiveStorage.removeProjectEntryUnlocked",
      )((operation: string, entry: ProjectSessionArchiveMetadata) =>
        Effect.all([
          fileSystem.remove(projectEntryPath(entry.projectPath, entry.sessionId), {
            force: true,
          }),
          fileSystem.remove(locatorPath(entry.sessionId), { force: true }),
        ]).pipe(
          Effect.asVoid,
          Effect.mapError((cause) => archiveError(operation, entry.sessionId, cause)),
        ),
      );

      const directoryInput = (location: SessionArchiveLocation, resolved: boolean) => ({
        workingDirectory: location.cwd,
        root: resolved ? location.resolvedRoot : location.activeRoot,
        direct: location.direct,
      });

      const findAt = Effect.fn("SessionArchiveStorage.findSessionFile")(function* (
        sessionId: string,
        location: SessionArchiveLocation,
        resolved: boolean,
      ) {
        return yield* Effect.tryPromise(() =>
          findSessionFileById(sessionId, directoryInput(location, resolved)),
        );
      });

      const findMetadataAt = Effect.fn("SessionArchiveStorage.findSessionFileMetadata")(function* (
        sessionId: string,
        location: SessionArchiveLocation,
        resolved: boolean,
      ) {
        return yield* Effect.tryPromise(() =>
          findSessionFileMetadataById(sessionId, directoryInput(location, resolved)),
        );
      });

      // Unlike request-local discovery/title projections, this retains only decoded
      // Cake metadata. A backend Layer owns it, never transcript content. Other
      // backends/tools can replace the file: validate its version on every read.
      // Nanosecond ctime also detects in-place edits that preserve size/mtime.
      const indexVersion = Effect.fn("SessionArchiveStorage.indexVersion")(() =>
        Effect.tryPromise({
          try: async () => {
            try {
              const info = await stat(indexPath, { bigint: true });
              return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
            } catch (cause) {
              if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
                return "absent";
              throw cause;
            }
          },
          catch: (cause) => archiveError("resolution", "", cause),
        }),
      );
      const decodedIndex = yield* Cache.makeWith(
        (_version: string) =>
          readDocument("resolution", "", indexPath, SessionResolutionIndex).pipe(
            Effect.map((stored) => {
              const index = stored ?? { version: 1 as const, directories: {} };
              // Snapshots must not let a caller mutate the retained authority.
              for (const ids of Object.values(index.directories)) Object.freeze(ids);
              Object.freeze(index.directories);
              return Object.freeze(index);
            }),
          ),
        {
          capacity: 1,
          timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
        },
      );
      // Callers already holding indexUpdates must use the unlocked read. In
      // particular, initialization cannot race a write and publish stale state.
      const readIndexUnlocked = Effect.fn("SessionArchiveStorage.readIndexUnlocked")(function* () {
        const version = yield* indexVersion();
        return yield* Cache.get(decodedIndex, version).pipe(
          Effect.onInterrupt(() => Cache.invalidate(decodedIndex, version)),
        );
      });
      const readIndex = Effect.fn("SessionArchiveStorage.readIndex")(() =>
        indexUpdates.withPermits(1)(readIndexUnlocked()),
      );
      const writeIndexUnlocked = Effect.fn("SessionArchiveStorage.writeIndexUnlocked")(function* (
        operation: string,
        sessionId: string,
        directories: typeof SessionResolutionIndex.Type.directories,
      ) {
        // Invalidate before attempting persistence, including ambiguous failures.
        // The next read decodes the committed file, never speculative state.
        yield* Cache.invalidateAll(decodedIndex);
        yield* atomicWriteFile(
          fileSystem,
          path,
          indexPath,
          `${JSON.stringify({ version: 1, directories }, null, 2)}\n`,
          (_stage, cause) => archiveError(operation, sessionId, cause),
        );
      });

      const readResolvedIds = Effect.fn("SessionArchiveStorage.readResolvedIds")(function* (
        location: SessionArchiveLocation,
      ) {
        const index = yield* readIndex();
        return new Set(
          index.directories[sessionDirectoryPath(directoryInput(location, false))] ?? [],
        );
      });

      const setResolution = Effect.fn("SessionArchiveStorage.setResolution")(
        (
          sessionId: string,
          location: SessionArchiveLocation,
          resolved: boolean,
          peers: readonly string[] = [],
        ) =>
          indexUpdates.withPermits(1)(
            Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                const index = yield* restore(readIndexUnlocked());
                const directory = sessionDirectoryPath(directoryInput(location, false));
                const ids = new Set(index.directories[directory] ?? []);
                const members = [sessionId, ...peers];
                if (members.every((id) => ids.has(id) === resolved)) return false;
                for (const id of members) {
                  if (resolved) ids.add(id);
                  else ids.delete(id);
                }
                const directories = { ...index.directories };
                if (ids.size === 0) delete directories[directory];
                else directories[directory] = [...ids];
                yield* writeIndexUnlocked("resolution", sessionId, directories);
                return true;
              }),
            ),
          ),
      );

      // Storage migration only: old installations moved resolved Pi files out of
      // their normal directory. Record resolution before moving each one back;
      // interruption/restart can safely retry without losing that status.
      const migrateLocationUncached = Effect.fn("SessionArchiveStorage.migrateLocationUncached")(
        function* (location: SessionArchiveLocation) {
          if (
            sessionDirectoryPath(directoryInput(location, true)) ===
            sessionDirectoryPath(directoryInput(location, false))
          )
            return;
          yield* streamSessionFiles(directoryInput(location, true)).pipe(
            Stream.runForEach((item) =>
              withUpdateLock(
                locatorPath(item.id),
                Effect.uninterruptibleMask((restore) =>
                  Effect.gen(function* () {
                    const source = yield* restore(findAt(item.id, location, true));
                    if (!source) return;
                    if (yield* restore(findAt(item.id, location, false)))
                      return yield* archiveError(
                        "migrateLocation",
                        item.id,
                        new Error(`Session ${item.id} exists in both namespaces`),
                      );
                    yield* setResolution(item.id, location, true);
                    const directory = sessionDirectoryPath(directoryInput(location, false));
                    yield* fileSystem.makeDirectory(directory, {
                      recursive: true,
                      mode: 0o700,
                    });
                    yield* fileSystem.rename(source, path.join(directory, path.basename(source)));
                  }),
                ),
              ),
            ),
            Effect.mapError((cause) => archiveError("migrateLocation", "", cause)),
          );
        },
      );

      const migrationKey = (location: SessionArchiveLocation, route = makeSessionRouter()) =>
        Object.freeze({
          cwd: path.resolve(location.cwd),
          activeRoot: path.resolve(location.activeRoot),
          resolvedRoot: path.resolve(location.resolvedRoot),
          direct: location.direct ?? false,
          // Pi's custom-directory routing can change while the backend lives.
          activeDirectory: route(directoryInput(location, false)).directory,
          resolvedDirectory: route(directoryInput(location, true)).directory,
        });

      // Normal resolve/restore never writes legacy roots. V1 root rebinding above
      // explicitly invalidates its location when it moves a legacy archive here.
      // Keep one success marker per location for this Layer's lifetime. Failed or
      // interrupted scans retry; concurrent callers share initialization. Restart
      // scans again, so interrupted moves recover from the persisted index.
      const migratedLocations = yield* Cache.makeWith(migrateLocationUncached, {
        capacity: Number.POSITIVE_INFINITY,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
      });
      const migrateLocation = Effect.fn("SessionArchiveStorage.migrateLocation")((
        location: SessionArchiveLocation,
        key = migrationKey(location),
      ) => {
        return Cache.get(migratedLocations, key).pipe(
          // The pinned Cache can retain an interrupted lookup. Never replay a
          // cancelled migration to a later caller as initialization state.
          Effect.onInterrupt(() => Cache.invalidate(migratedLocations, key)),
        );
      });

      const resolvedIds = Effect.fn("SessionArchiveStorage.resolvedIds")(function* (
        location: SessionArchiveLocation,
      ) {
        yield* migrateLocation(location);
        return yield* readResolvedIds(location);
      });

      const resolvedIdsAt = Effect.fn("SessionArchiveStorage.resolvedIdsAt")(function* (
        locations: ReadonlyArray<SessionArchiveLocation>,
      ) {
        const route = makeSessionRouter();
        const keys = locations.map((location) => migrationKey(location, route));
        const migrated = yield* Effect.forEach(locations, (location, index) =>
          migrateLocation(location, keys[index]).pipe(
            Effect.as(true),
            Effect.catch(() => Effect.succeed(false)),
          ),
        );
        const { directories } = yield* readIndex();
        return keys.map(({ activeDirectory }, index) =>
          migrated[index] ? new Set(directories[activeDirectory] ?? []) : undefined,
        );
      });

      const existsAt = Effect.fn("SessionArchiveStorage.existsAt")(function* (
        sessionId: string,
        location: SessionArchiveLocation,
      ) {
        const binding = yield* privateBinding(sessionId);
        return binding
          ? matchesLocation(binding, location)
          : Boolean(yield* findAt(sessionId, location, false));
      });

      const setResolvedUnlocked = Effect.fn("SessionArchiveStorage.setResolvedUnlocked")(
        function* (sessionId: string, location: SessionArchiveLocation, resolved: boolean) {
          if (!(yield* existsAt(sessionId, location)))
            return yield* archiveError(
              resolved ? "resolve" : "restore",
              sessionId,
              `Cake could not find session ${sessionId}`,
            );
          return yield* setResolution(sessionId, location, resolved);
        },
        (effect, sessionId, _location, resolved) =>
          effect.pipe(
            Effect.mapError((cause) =>
              archiveError(resolved ? "resolve" : "restore", sessionId, cause),
            ),
          ),
      );

      const deleteAtUnlocked = Effect.fn("SessionArchiveStorage.deleteAtUnlocked")(
        function* (
          operation: "delete" | "deleteResolved",
          sessionId: string,
          location: SessionArchiveLocation,
        ) {
          const binding = yield* privateBinding(sessionId);
          const source = binding ? undefined : yield* findAt(sessionId, location, false);
          if (
            (binding ? !matchesLocation(binding, location) : !source) ||
            (operation === "deleteResolved" && !(yield* readResolvedIds(location)).has(sessionId))
          )
            return yield* archiveError(
              operation,
              sessionId,
              `Cake could not find ${operation === "deleteResolved" ? "resolved " : ""}session ${sessionId}`,
            );
          if (source) yield* fileSystem.remove(source);
          else if (Option.isSome(bindings)) {
            yield* bindings.value.markDeleted(sessionId);
            // The session is gone from here on, so a leftover record cannot undo the delete.
            if (Option.isSome(cards))
              yield* cards.value
                .remove(sessionId)
                .pipe(
                  Effect.catch((error) =>
                    Effect.logWarning("Could not remove a deleted session's cards", error),
                  ),
                );
          }
          yield* setResolution(sessionId, location, false);
          const entry = yield* readProjectEntry(operation, sessionId);
          if (entry) yield* removeProjectEntryUnlocked(operation, entry);
        },
        (effect, operation, sessionId) =>
          effect.pipe(Effect.mapError((cause) => archiveError(operation, sessionId, cause))),
      );

      const filenameIndexes = yield* makeSessionDirectoryIndexCache();
      const directoryVersion = (sessionId: string, directory: string) =>
        Effect.tryPromise({
          try: () => sessionDirectoryVersion(directory),
          catch: (cause) => archiveError("locateAcross", sessionId, cause),
        });
      const indexedMatch = Effect.fn("SessionArchiveStorage.indexedMatch")(function* (
        sessionId: string,
        cwd: string,
        { directory, shared }: ReturnType<typeof sessionRouting>,
      ) {
        const index = yield* withUpdateLock(
          `filename-index:${directory}`,
          Effect.gen(function* () {
            const version = yield* directoryVersion(sessionId, directory);
            if (version === undefined) {
              yield* Cache.invalidate(filenameIndexes, directory);
              return undefined;
            }
            const cached = Option.getOrUndefined(
              yield* Cache.getOption(filenameIndexes, directory).pipe(
                Effect.mapError((cause) => archiveError("locateAcross", sessionId, cause)),
              ),
            );
            if (cached?.version === version) return cached.index;
            // A failed or interrupted refresh must not retain an obsolete index.
            yield* Cache.invalidate(filenameIndexes, directory);
            return (yield* Cache.get(filenameIndexes, directory).pipe(
              Effect.mapError((cause) => archiveError("locateAcross", sessionId, cause)),
            ))?.index;
          }),
        );
        if (!index) return false;
        return yield* Effect.tryPromise({
          try: async () => {
            const file = index.find(sessionId);
            if (file === undefined) return false;
            if (shared) return piSessionFileMatchesWorkingDirectory(cwd, sessionId, file);
            // A directory version validates the names, not the original after
            // that check. Re-stat the exact hit, never open a default-layout body.
            try {
              return (await lstat(file)).isFile();
            } catch (cause) {
              if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
                return false;
              throw cause;
            }
          },
          catch: (cause) => archiveError("locateAcross", sessionId, cause),
        });
      });

      const locate = Effect.fn("SessionArchiveStorage.locate")(
        function* (sessionId: string, location: SessionArchiveLocation) {
          const binding = yield* privateBinding(sessionId, true);
          if (binding) {
            if (!matchesLocation(binding, location)) return undefined;
            return (yield* readResolvedIds(location)).has(sessionId)
              ? ("resolved" as const)
              : ("active" as const);
          }
          yield* migrateLocation(location);
          if (
            !(yield* indexedMatch(
              sessionId,
              location.cwd,
              sessionRouting(directoryInput(location, false)),
            ))
          )
            return undefined;
          return (yield* readResolvedIds(location)).has(sessionId)
            ? ("resolved" as const)
            : ("active" as const);
        },
        (effect, sessionId) =>
          effect.pipe(Effect.mapError((cause) => archiveError("locate", sessionId, cause))),
      );

      const locateAcross = Effect.fn("SessionArchiveStorage.locateAcross")(function* <A>(
        sessionId: string,
        candidates: ReadonlyArray<A>,
        locationOf: (candidate: A) => SessionArchiveLocation,
      ) {
        const binding = yield* privateBinding(sessionId, true);
        if (binding)
          return candidates.filter((candidate) => matchesLocation(binding, locationOf(candidate)));
        const routed = candidates.map((candidate) => {
          const location = locationOf(candidate);
          const active = sessionRouting(directoryInput(location, false));
          const legacy = sessionRouting(directoryInput(location, true));
          return { candidate, location, active, legacy };
        });
        // In the normal layout all legacy locations sit beneath one root;
        // if it is absent, no child of that root can contain a duplicate.
        const parents = new Set(
          routed
            .filter(({ active, legacy }) => active.directory !== legacy.directory)
            .map(({ legacy }) => path.dirname(legacy.directory)),
        );
        const [legacyParent] = parents;
        const noLegacyDirectory =
          candidates.length > 1 &&
          parents.size === 1 &&
          legacyParent !== undefined &&
          (yield* directoryVersion(sessionId, legacyParent)) === undefined;
        // Discover before migrating: one source must not be moved before a
        // second checkout with the same ID has been ruled out.
        const checked = yield* Effect.forEach(
          routed,
          ({ candidate, location, active, legacy }) =>
            Effect.gen(function* () {
              const found = yield* indexedMatch(sessionId, location.cwd, active);
              const foundLegacy =
                !noLegacyDirectory &&
                active.directory !== legacy.directory &&
                (yield* indexedMatch(sessionId, location.cwd, legacy));
              if (found && foundLegacy)
                return yield* new SessionArchiveStorageError({
                  operation: "locateAcross",
                  sessionId,
                  message: `Session ${sessionId} exists in both namespaces`,
                });
              return found || foundLegacy ? { candidate, location, foundLegacy } : undefined;
            }),
          { concurrency: 8 },
        );
        const matches = checked.filter((match) => match !== undefined);
        const [match, ...collisions] = matches;
        if (!match || collisions.length > 0) return matches.map(({ candidate }) => candidate);
        // Recheck exact presence/resolution and retain the existing legacy
        // migration path. A warm discovery can see a newly arrived legacy file.
        if (match.foundLegacy)
          yield* Cache.invalidate(migratedLocations, migrationKey(match.location));
        return (yield* locate(sessionId, match.location)) ? [match.candidate] : [];
      });

      const locateMany = Effect.fn("SessionArchiveStorage.locateMany")(
        function* (sessionIds: ReadonlyArray<string>, location: SessionArchiveLocation) {
          if (sessionIds.length === 0) return new Set<string>();
          const found = new Set<string>();
          const nativeIds = new Set<string>();
          for (const sessionId of sessionIds) {
            const binding = yield* privateBinding(sessionId);
            if (!binding) nativeIds.add(sessionId);
            else if (matchesLocation(binding, location)) found.add(sessionId);
          }
          if (!nativeIds.size) {
            if (found.size) yield* readResolvedIds(location);
            return found;
          }
          // Preserve interrupted-migration repair before observing active originals.
          yield* migrateLocation(location);
          const files = yield* Effect.tryPromise({
            try: (signal) =>
              findSessionFilesByIds(nativeIds, directoryInput(location, false), signal),
            catch: (cause) => archiveError("locateMany", "", cause),
          });
          // Exact locate also validates the resolution authority for present files.
          // Keep that corruption behavior, but read it once for the whole batch.
          for (const id of files.keys()) found.add(id);
          if (found.size > 0) yield* readResolvedIds(location);
          return found;
        },
        (effect) => effect.pipe(Effect.mapError((cause) => archiveError("locateMany", "", cause))),
      );

      const resolvedNative = (location: SessionArchiveLocation) =>
        Stream.unwrap(
          resolvedIds(location).pipe(
            Effect.map((ids) =>
              streamSessionFiles(directoryInput(location, false)).pipe(
                Stream.filter((item) => ids.has(item.id)),
              ),
            ),
          ),
        ).pipe(
          Stream.mapEffect(
            (item) =>
              sessionTitleFromFile(item.path, location.cwd).pipe(
                Effect.map((title) => ({
                  id: item.id,
                  title,
                  created: item.createdAt,
                  modified: item.modifiedAt,
                  messageCount: 0,
                  resolved: true,
                })),
                Effect.mapError((cause) => archiveError("resolved", item.id, cause)),
              ),
            { concurrency: 16 },
          ),
          Stream.mapError((cause) => archiveError("resolved", "", cause)),
        );

      const resolved = (location: SessionArchiveLocation) =>
        resolvedNative(location).pipe(
          Stream.concat(
            Stream.unwrap(
              readResolvedIds(location).pipe(
                Effect.map((ids) =>
                  Stream.fromIterable(ids).pipe(
                    Stream.mapEffect(privateBinding),
                    Stream.filter(
                      (binding): binding is SessionBinding =>
                        binding !== undefined && matchesLocation(binding, location),
                    ),
                    Stream.map(bindingSummary),
                  ),
                ),
              ),
            ),
          ),
        );

      const resolvedEntry = Effect.fn("SessionArchiveStorage.resolvedEntry")(function* (
        sessionId: string,
        location: SessionArchiveLocation,
      ) {
        if (!(yield* resolvedIds(location)).has(sessionId)) return undefined;
        const binding = yield* privateBinding(sessionId);
        if (binding)
          return matchesLocation(binding, location) ? bindingSummary(binding) : undefined;
        const item = yield* findMetadataAt(sessionId, location, false).pipe(
          Effect.mapError((cause) => archiveError("resolvedEntry", sessionId, cause)),
        );
        if (!item) return undefined;
        const title = yield* sessionTitleFromFile(item.path, location.cwd).pipe(
          Effect.mapError((cause) => archiveError("resolvedEntry", sessionId, cause)),
        );
        return {
          id: item.id,
          title,
          created: item.createdAt,
          modified: item.modifiedAt,
          messageCount: 0,
          resolved: true,
        };
      });

      const resolvedProjectEntry = Effect.fn("SessionArchiveStorage.resolvedProjectEntry")(
        function* (sessionId: string) {
          const entry = yield* withUpdateLock(
            locatorPath(sessionId),
            readProjectEntry("resolvedProjectEntry", sessionId),
          );
          if (!entry) return undefined;
          const location = {
            cwd: entry.workingDirectory,
            activeRoot: entry.activeRoot,
            resolvedRoot: entry.resolvedRoot,
          };
          yield* migrateLocation(location);
          return (yield* readResolvedIds(location)).has(sessionId) ? entry : undefined;
        },
      );

      const resolveProject = Effect.fn("SessionArchiveStorage.resolveProject")(
        (
          sessionId: string,
          location: SessionArchiveLocation,
          context: ProjectSessionArchiveContext,
          peers: readonly string[] = [],
        ) =>
          migrateLocation(location).pipe(
            Effect.andThen(
              withUpdateLock(
                locatorPath(sessionId),
                Effect.uninterruptibleMask((restore) =>
                  Effect.gen(function* () {
                    const prepare = Effect.fn("SessionArchiveStorage.prepareEntry")(function* (
                      sessionId: string,
                    ) {
                      const binding = yield* restore(privateBinding(sessionId));
                      const item = binding
                        ? matchesLocation(binding, location)
                          ? bindingSummary(binding)
                          : undefined
                        : yield* restore(
                            findMetadataAt(sessionId, location, false).pipe(
                              Effect.mapError((cause) =>
                                archiveError("resolveProject", sessionId, cause),
                              ),
                            ),
                          );
                      if (!item)
                        return yield* archiveError(
                          "resolveProject",
                          sessionId,
                          new Error(`Cake could not find session ${sessionId}`),
                        );
                      const title =
                        "path" in item
                          ? yield* restore(
                              sessionTitleFromFile(item.path, location.cwd).pipe(
                                Effect.mapError((cause) =>
                                  archiveError("resolveProject", sessionId, cause),
                                ),
                              ),
                            )
                          : item.title;
                      const entryBase = {
                        version: 2 as const,
                        sessionId,
                        projectPath: context.projectPath,
                        projectName: context.projectName,
                        workingDirectory: location.cwd,
                        activeRoot: location.activeRoot,
                        resolvedRoot: location.resolvedRoot,
                        ...("integration" in item
                          ? {
                              integration: item.integration,
                              createdAt: item.created,
                              modifiedAt: item.modified,
                            }
                          : { createdAt: item.createdAt, modifiedAt: item.modifiedAt }),
                        title,
                      };
                      return ProjectSessionArchiveMetadata.make(
                        context.worktreeName
                          ? { ...entryBase, worktreeName: context.worktreeName }
                          : entryBase,
                      );
                    });
                    const entry = yield* prepare(sessionId);
                    if (peers.length) {
                      // Both exact lookup and project listings filter by the resolution
                      // index. Stage every locator first, then commit all IDs in one rename.
                      // A crash during staging leaves only invisible, retryable metadata.
                      for (const id of peers)
                        yield* writeProjectEntry("resolveProject", yield* prepare(id));
                      yield* writeProjectEntryUnlocked("resolveProject", entry);
                      return yield* setResolution(sessionId, location, true, peers);
                    }
                    const changed = yield* setResolution(sessionId, location, true);
                    yield* restore(writeProjectEntryUnlocked("resolveProject", entry)).pipe(
                      Effect.onExit((exit) =>
                        Exit.isSuccess(exit) || !changed
                          ? Effect.void
                          : Effect.all(
                              [
                                removeProjectEntryUnlocked("resolveProjectCompensation", entry),
                                setResolvedUnlocked(sessionId, location, false).pipe(Effect.asVoid),
                              ],
                              { concurrency: "unbounded", discard: true },
                            ),
                      ),
                    );
                    return changed;
                  }),
                ),
              ),
            ),
          ),
      );

      const restoreProject = Effect.fn("SessionArchiveStorage.restoreProject")(
        (sessionId: string, peers: readonly string[] = []) =>
          resolvedProjectEntry(sessionId).pipe(
            Effect.andThen(
              withUpdateLock(
                locatorPath(sessionId),
                Effect.uninterruptibleMask((restore) =>
                  Effect.gen(function* () {
                    const entry = yield* restore(readProjectEntry("restoreProject", sessionId));
                    if (!entry) return undefined;
                    const location = {
                      cwd: entry.workingDirectory,
                      activeRoot: entry.activeRoot,
                      resolvedRoot: entry.resolvedRoot,
                    };
                    yield* restore(existsAt(sessionId, location)).pipe(
                      Effect.mapError((cause) => archiveError("restoreProject", sessionId, cause)),
                      Effect.flatMap((file) =>
                        file
                          ? Effect.void
                          : Effect.fail(
                              archiveError(
                                "restoreProject",
                                sessionId,
                                new Error(`Cake could not find session ${sessionId}`),
                              ),
                            ),
                      ),
                    );
                    if (peers.length) {
                      for (const id of peers) {
                        if (
                          !(yield* existsAt(id, location).pipe(
                            Effect.mapError((cause) => archiveError("restoreProject", id, cause)),
                          ))
                        )
                          return yield* archiveError(
                            "restoreProject",
                            id,
                            new Error(`Cake could not find session ${id}`),
                          );
                      }
                      yield* setResolution(sessionId, location, false, peers);
                      // Resolution is already committed. Stale locators are invisible
                      // and overwritten by the next Resolve; never roll back one peer.
                      for (const id of [...peers, sessionId]) {
                        yield* removeProjectEntryUnlocked("restoreProject", {
                          ...entry,
                          sessionId: id,
                        }).pipe(Effect.catch((error) => Effect.logWarning(error)));
                      }
                      return entry;
                    }
                    const changed = yield* setResolution(sessionId, location, false);
                    yield* restore(removeProjectEntryUnlocked("restoreProject", entry)).pipe(
                      Effect.onExit((exit) =>
                        Exit.isSuccess(exit)
                          ? Effect.void
                          : Effect.all(
                              [
                                writeProjectEntryUnlocked("restoreProjectCompensation", entry),
                                changed
                                  ? setResolvedUnlocked(sessionId, location, true).pipe(
                                      Effect.asVoid,
                                    )
                                  : Effect.void,
                              ],
                              { concurrency: "unbounded", discard: true },
                            ),
                      ),
                    );
                    return entry;
                  }),
                ),
              ),
            ),
          ),
      );

      const deleteResolvedProject = Effect.fn("SessionArchiveStorage.deleteResolvedProject")(
        (sessionId: string) =>
          resolvedProjectEntry(sessionId).pipe(
            Effect.andThen(
              withUpdateLock(
                locatorPath(sessionId),
                Effect.gen(function* () {
                  const entry = yield* readProjectEntry("deleteResolvedProject", sessionId);
                  if (!entry)
                    return yield* archiveError(
                      "deleteResolvedProject",
                      sessionId,
                      new Error("Only resolved project sessions can be deleted"),
                    );
                  yield* deleteAtUnlocked("deleteResolved", sessionId, {
                    cwd: entry.workingDirectory,
                    activeRoot: entry.activeRoot,
                    resolvedRoot: entry.resolvedRoot,
                  });
                }),
              ),
            ),
          ),
      );

      // Decoded entries, by project directory and then file name. Every listing checks each
      // file's version, so an entry is used only while its file is the one that was read. Atomic
      // writes change the inode, and edits in place change ctime.
      const decodedEntries = new Map<
        string,
        ReadonlyMap<string, { version: string; entry: ProjectSessionArchiveMetadata }>
      >();

      /** Authoritative entries currently owned by this project, resolved or not. */
      const projectEntries = Effect.fn("SessionArchiveStorage.projectEntries")(function* (
        projectPath: string,
      ) {
        const directory = projectDirectory(projectPath);
        const listingError = (cause: unknown) => archiveError("resolvedProjects", "", cause);
        const exists = yield* fileSystem.exists(directory).pipe(Effect.mapError(listingError));
        const items = exists
          ? yield* fileSystem.readDirectory(directory).pipe(Effect.mapError(listingError))
          : [];
        const names = items.filter((item) => item.endsWith(".json"));
        const versions = yield* Effect.tryPromise({
          try: (signal) =>
            fileVersions(
              names.map((name) => path.join(directory, name)),
              signal,
            ),
          catch: listingError,
        });
        const known = decodedEntries.get(directory);
        const current = new Map<
          string,
          { version: string; entry: ProjectSessionArchiveMetadata }
        >();
        const entries = yield* Effect.forEach(
          names.map((name, index) => ({ name, version: versions[index] })),
          ({ name, version }) => {
            const cached = known?.get(name);
            if (cached !== undefined && cached.version === version) {
              current.set(name, cached);
              return Effect.succeed(cached.entry);
            }
            return readDocument(
              "resolvedProjects",
              "",
              path.join(directory, name),
              StoredProjectSessionArchiveMetadata,
            ).pipe(
              Effect.flatMap((entry) => {
                if (entry?.version === 1)
                  return withUpdateLock(
                    locatorPath(entry.sessionId),
                    readProjectEntry("resolvedProjects", entry.sessionId),
                  );
                if (entry && version !== undefined)
                  current.set(name, { version, entry: Object.freeze(entry) });
                return Effect.succeed(entry);
              }),
            );
          },
          { concurrency: 16 },
        );
        // Entries of removed files go with the previous listing.
        decodedEntries.set(directory, current);
        return entries.filter(
          (entry): entry is ProjectSessionArchiveMetadata =>
            entry !== undefined && entry.projectPath === projectPath,
        );
      });

      const resolvedProjects = (projectPath: string) =>
        Stream.unwrap(
          projectEntries(projectPath).pipe(
            Effect.flatMap((entries) =>
              Effect.gen(function* () {
                // Many entries share a worktree: migrate each location once, then read
                // the resolution index once for the whole project.
                const locations = new Map<string, SessionArchiveLocation>();
                for (const entry of entries)
                  locations.set(
                    JSON.stringify([entry.workingDirectory, entry.activeRoot, entry.resolvedRoot]),
                    {
                      cwd: entry.workingDirectory,
                      activeRoot: entry.activeRoot,
                      resolvedRoot: entry.resolvedRoot,
                    },
                  );
                const route = makeSessionRouter();
                const migrations = Array.from(locations.values(), (location) => ({
                  location,
                  key: migrationKey(location, route),
                }));
                for (const { location, key } of migrations) yield* migrateLocation(location, key);
                const index = yield* readIndex();
                const currentRoute = makeSessionRouter();
                return Stream.fromIterable(
                  entries.filter((entry) =>
                    index.directories[
                      currentRoute({
                        workingDirectory: entry.workingDirectory,
                        root: entry.activeRoot,
                      }).directory
                    ]?.includes(entry.sessionId),
                  ),
                );
              }),
            ),
          ),
        );

      const projectTitles = Effect.fn("SessionArchiveStorage.projectTitles")(function* (
        entries: ReadonlyArray<ProjectSessionArchiveMetadata>,
      ) {
        const titles = new Map<string, string>();
        const legacyLocations = new Map<string, ProjectSessionArchiveMetadata[]>();
        for (const entry of entries) {
          if (entry.title !== undefined) {
            titles.set(entry.sessionId, entry.title);
            continue;
          }
          const key = sessionDirectoryPath({
            workingDirectory: entry.workingDirectory,
            root: entry.activeRoot,
          });
          // Shared custom directories still require cwd-specific SDK membership filtering.
          const locationKey = JSON.stringify([key, entry.workingDirectory]);
          const group = legacyLocations.get(locationKey) ?? [];
          group.push(entry);
          legacyLocations.set(locationKey, group);
        }
        for (const group of legacyLocations.values()) {
          const location = group[0];
          if (!location) continue;
          const files = yield* Effect.tryPromise({
            try: (signal) =>
              findSessionFilesByIds(
                new Set(group.map((entry) => entry.sessionId)),
                { workingDirectory: location.workingDirectory, root: location.activeRoot },
                signal,
              ),
            catch: (cause) => archiveError("projectTitles", "", cause),
          });
          for (const entry of group) {
            const file = files.get(entry.sessionId);
            if (!file) continue; // Missing legacy transcripts retain the honest ID fallback.
            const title = yield* sessionTitleFromFile(file, entry.workingDirectory).pipe(
              Effect.mapError((cause) => archiveError("projectTitles", entry.sessionId, cause)),
            );
            titles.set(entry.sessionId, title);
          }
        }
        return titles;
      });

      const projectMigrationComplete = Effect.fn("SessionArchiveStorage.projectMigrationComplete")(
        function* (projectPath: string) {
          return yield* fileSystem
            .exists(projectMigrationPath(projectPath))
            .pipe(Effect.mapError((cause) => archiveError("projectMigrationComplete", "", cause)));
        },
      );

      const migrateProject = (
        projectPath: string,
        projectName: string,
        sources: ReadonlyArray<ProjectSessionArchiveMigrationSource>,
      ) => {
        const seenSessionIds = new Set<string>();
        // Metadata-only sessions are already indexed. Include them in the very
        // first archive page without discovering or rewriting native history.
        const retainedBindings: ProjectSessionArchiveMetadata[] = [];
        const retainedLocations = resolvedProjects(projectPath).pipe(
          Stream.filter((entry) => {
            if (!entry.integration || entry.integration === "pi") return true;
            retainedBindings.push(entry);
            return false;
          }),
          Stream.map((entry) => {
            const source: ProjectSessionArchiveMigrationSource = {
              location: {
                cwd: entry.workingDirectory,
                activeRoot: entry.activeRoot,
                resolvedRoot: entry.resolvedRoot,
              },
            };
            return entry.worktreeName ? { ...source, worktreeName: entry.worktreeName } : source;
          }),
        );
        const seenDirectories = new Set<string>();
        const discovered = Stream.fromIterable(sources).pipe(
          Stream.concat(retainedLocations),
          Stream.filter((source) => {
            const directory = sessionDirectoryPath(directoryInput(source.location, false));
            if (seenDirectories.has(directory)) return false;
            seenDirectories.add(directory);
            return true;
          }),
          Stream.flatMap(
            (source) =>
              Stream.unwrap(
                resolvedIds(source.location).pipe(
                  Effect.map((ids) =>
                    streamSessionFiles(directoryInput(source.location, false)).pipe(
                      Stream.filter((item) => ids.has(item.id)),
                      Stream.filterEffect((item) =>
                        privateBinding(item.id).pipe(Effect.map((binding) => !binding)),
                      ),
                      Stream.mapError((cause) => archiveError("migrateProject", "", cause)),
                    ),
                  ),
                ),
              ).pipe(
                Stream.mapEffect((item) =>
                  Effect.gen(function* () {
                    if (seenSessionIds.has(item.id))
                      return yield* archiveError(
                        "migrateProject",
                        item.id,
                        new Error(`Session ID collision detected: ${item.id}`),
                      );
                    seenSessionIds.add(item.id);
                    const entryBase = {
                      version: 2 as const,
                      sessionId: item.id,
                      projectPath,
                      projectName,
                      workingDirectory: source.location.cwd,
                      activeRoot: source.location.activeRoot,
                      resolvedRoot: source.location.resolvedRoot,
                      createdAt: item.createdAt,
                      modifiedAt: item.modifiedAt,
                    };
                    const entry = ProjectSessionArchiveMetadata.make(
                      source.worktreeName
                        ? { ...entryBase, worktreeName: source.worktreeName }
                        : entryBase,
                    );
                    yield* writeProjectEntry("migrateProject", entry);
                    return entry;
                  }),
                ),
              ),
            { concurrency: 8 },
          ),
        );
        const markComplete = Effect.gen(function* () {
          const encoded = yield* Schema.encodeEffect(ProjectSessionArchiveMigration)({
            version: 1,
            projectPath,
          }).pipe(Effect.mapError((cause) => archiveError("migrateProject", "", cause)));
          yield* atomicWriteFile(
            fileSystem,
            path,
            projectMigrationPath(projectPath),
            `${JSON.stringify(encoded)}\n`,
            (_stage, cause) => archiveError("migrateProject", "", cause),
          );
        });
        return Stream.unwrap(
          projectMigrationComplete(projectPath).pipe(
            Effect.map((complete) =>
              complete
                ? resolvedProjects(projectPath)
                : discovered.pipe(
                    Stream.concat(Stream.suspend(() => Stream.fromIterable(retainedBindings))),
                    Stream.concat(Stream.fromEffect(markComplete).pipe(Stream.drain)),
                  ),
            ),
          ),
        );
      };

      const relocate = Effect.fn("SessionArchiveStorage.relocate")(
        (
          sessionId: string,
          from: SessionArchiveLocation,
          to: SessionArchiveLocation,
          resolved: boolean,
          metadata?: ProjectSessionArchiveMetadata,
        ) =>
          withUpdateLock(
            locatorPath(sessionId),
            Effect.gen(function* () {
              // V1 entry migration can itself read resolution metadata. Do it
              // before taking indexUpdates to avoid recursively taking that lock.
              const previous = yield* readProjectEntry("relocate", sessionId);
              return yield* indexUpdates.withPermits(1)(
                Effect.uninterruptibleMask((restore) =>
                  Effect.gen(function* () {
                    const index = yield* restore(readIndexUnlocked());
                    const sourceDirectory = sessionDirectoryPath(directoryInput(from, false));
                    const destinationDirectory = sessionDirectoryPath(directoryInput(to, false));
                    const directories = { ...index.directories };
                    const sourceIds = new Set(directories[sourceDirectory] ?? []);
                    sourceIds.delete(sessionId);
                    if (sourceIds.size) directories[sourceDirectory] = [...sourceIds];
                    else delete directories[sourceDirectory];
                    const destinationIds = new Set(directories[destinationDirectory] ?? []);
                    if (resolved) destinationIds.add(sessionId);
                    else destinationIds.delete(sessionId);
                    if (destinationIds.size)
                      directories[destinationDirectory] = [...destinationIds];
                    else delete directories[destinationDirectory];
                    const original = previous ?? metadata;
                    const updated =
                      original && resolved
                        ? {
                            ...original,
                            workingDirectory: to.cwd,
                            activeRoot: to.activeRoot,
                            resolvedRoot: to.resolvedRoot,
                          }
                        : undefined;
                    yield* Effect.gen(function* () {
                      if (updated) yield* writeProjectEntryUnlocked("relocate", updated);
                      else if (previous) yield* removeProjectEntryUnlocked("relocate", previous);
                      yield* writeIndexUnlocked("relocate", sessionId, directories);
                    }).pipe(
                      Effect.onExit((exit) =>
                        Exit.isSuccess(exit)
                          ? Effect.void
                          : previous
                            ? writeProjectEntryUnlocked("relocateCompensation", previous)
                            : updated
                              ? removeProjectEntryUnlocked("relocateCompensation", updated)
                              : Effect.void,
                      ),
                    );
                  }),
                ),
              );
            }),
          ),
      );

      return SessionArchiveStorage.of({
        projectTitles,
        relocate,
        resolve: Effect.fn("SessionArchiveStorage.resolve")((sessionId, location) =>
          migrateLocation(location).pipe(
            Effect.andThen(
              withUpdateLock(
                locatorPath(sessionId),
                setResolvedUnlocked(sessionId, location, true),
              ),
            ),
          ),
        ),
        restore: Effect.fn("SessionArchiveStorage.restore")((sessionId, location) =>
          migrateLocation(location).pipe(
            Effect.andThen(
              withUpdateLock(
                locatorPath(sessionId),
                setResolvedUnlocked(sessionId, location, false),
              ),
            ),
          ),
        ),
        deleteResolved: Effect.fn("SessionArchiveStorage.deleteResolved")((sessionId, location) =>
          migrateLocation(location).pipe(
            Effect.andThen(
              withUpdateLock(
                locatorPath(sessionId),
                deleteAtUnlocked("deleteResolved", sessionId, location),
              ),
            ),
          ),
        ),
        deleteAuxiliary: Effect.fn("SessionArchiveStorage.deleteAuxiliary")((sessionId, location) =>
          withUpdateLock(
            locatorPath(sessionId),
            Effect.gen(function* () {
              const source = yield* Effect.tryPromise(() =>
                findSessionFileById(sessionId, {
                  workingDirectory: location.cwd,
                  root: location.activeRoot,
                  direct: location.direct,
                }),
              );
              if (source) yield* fileSystem.remove(source);
            }),
          ).pipe(Effect.mapError((cause) => archiveError("deleteAuxiliary", sessionId, cause))),
        ),
        delete: Effect.fn("SessionArchiveStorage.delete")((sessionId, location) =>
          migrateLocation(location).pipe(
            Effect.andThen(
              withUpdateLock(
                locatorPath(sessionId),
                deleteAtUnlocked("delete", sessionId, location),
              ),
            ),
          ),
        ),
        locate,
        locateAcross,
        locateMany,
        resolutionSnapshot: readIndex,
        resolvedIdsAt,
        resolvedIds,
        recordedResolvedIds: readResolvedIds,
        resolved,
        resolvedEntry,
        resolveProject,
        restoreProject,
        deleteResolvedProject,
        resolvedProjects,
        projectMigrationComplete,
        migrateProject,
        resolvedProjectEntry,
      });
    }),
  );
