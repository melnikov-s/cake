import { createHash } from "node:crypto";
import { Context, Effect, FileSystem, Layer, Path, Schema, Semaphore } from "effect";
import type {
  IntegrationPluginError,
  IntegrationPluginInfo,
} from "../../../contracts/integrations/plugins";
import { atomicWriteFile } from "../../storage/internal/atomicFile";
import { IntegrationRegistry } from "../IntegrationRegistry";
import { failure, loadIntegration, pluginId } from "./loadIntegration";

type Confirm = (title: string, message: string) => Effect.Effect<boolean, IntegrationPluginError>;
type Change = (
  value: string,
  confirm: Confirm,
  onCommit?: () => void,
) => Effect.Effect<void, IntegrationPluginError>;

export class IntegrationPlugins extends Context.Service<
  IntegrationPlugins,
  {
    readonly list: () => Effect.Effect<readonly IntegrationPluginInfo[], IntegrationPluginError>;
    readonly install: Change;
    readonly remove: Change;
  }
>()("cake/services/integrations/plugins/IntegrationPlugins") {}

const digest = (source: string) => createHash("sha256").update(source).digest("hex");
const approval = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(1),
    path: Schema.NonEmptyString,
    fingerprint: Schema.NonEmptyString,
  }),
);

export const IntegrationPluginsLive = (stateDirectory: string) =>
  Layer.effect(
    IntegrationPlugins,
    Effect.gen(function* () {
      const registry = yield* IntegrationRegistry;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = path.join(stateDirectory, "integrations");
      // Only explicit approvals grant startup registration. A stray file in the
      // source directory or a changed snapshot is never an executable plugin.
      const approvals = path.join(stateDirectory, "integration-approvals");
      const file = (id: string) => path.join(approvals, `${id}.json`);
      const snapshot = (id: string) => path.join(directory, `${id}.ts`);
      const changes = yield* Semaphore.make(1);
      const installed = new Map<string, IntegrationPluginInfo>();

      // A bad plugin cannot prevent Pi or other integrations from starting. Retain the
      // failed registration so the user can remove it without losing session bindings.
      const restore = Effect.fn("IntegrationPlugins.restore")(function* (id: string) {
        const content = yield* fs.readFileString(file(id));
        const saved = yield* Schema.decodeUnknownEffect(approval)(content).pipe(
          Effect.mapError(() => failure(`Invalid integration file: ${file(id)}`)),
        );
        const source = yield* fs.readFileString(snapshot(id));
        if (digest(source) !== saved.fingerprint)
          return yield* failure(
            `Integration ${id} differs from the approved source. Remove and reinstall it.`,
          );
        const integration = yield* loadIntegration(source);
        if (integration.id !== id)
          return yield* failure(`Expected integration ${id}, got ${integration.id}`);
        yield* registry.register(integration);
        installed.set(id, {
          id,
          name: integration.name,
          builtin: false,
          path: saved.path,
          ...(integration.capabilities ? { capabilities: integration.capabilities } : null),
        });
      });
      const files = yield* fs.readDirectory(approvals).pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound" ? Effect.succeed([]) : Effect.fail(failure(error)),
        ),
        Effect.result,
      );
      if (files._tag === "Success") {
        for (const name of files.success) {
          if (!name.endsWith(".json")) continue;
          const id = name.slice(0, -5);
          if (!Schema.is(pluginId)(id) || id === "pi") continue;
          yield* restore(id).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                installed.set(id, { id, name: id, builtin: false, error: error.message });
              }),
            ),
          );
        }
      }

      const list = Effect.fn("IntegrationPlugins.list")(function* () {
        if (files._tag === "Failure") return yield* files.failure;
        const builtins = (yield* registry.list()).filter(({ id }) => !installed.has(id));
        return [
          ...builtins.map(({ id, name, capabilities }) => ({
            id,
            name,
            ...(capabilities ? { capabilities } : null),
            builtin: true,
          })),
          ...installed.values(),
        ];
      }, changes.withPermit);

      const install = Effect.fn("IntegrationPlugins.install")(function* (
        sourcePath: string,
        confirm: Confirm,
        onCommit?: () => void,
      ) {
        if (files._tag === "Failure") return yield* files.failure;
        if (!path.isAbsolute(sourcePath) || path.extname(sourcePath) !== ".ts")
          return yield* failure("Choose an absolute path to a TypeScript (.ts) integration.");
        const stat = yield* fs.stat(sourcePath).pipe(Effect.mapError(failure));
        if (stat.type !== "File") return yield* failure("Choose a regular TypeScript file.");
        // Approval applies to exactly these bytes, even if an editor replaces the file
        // while the user decides. Never evaluate code to populate the prompt.
        const source = yield* fs.readFileString(sourcePath).pipe(Effect.mapError(failure));
        const fingerprint = digest(source);
        if (
          !(yield* confirm(
            "Install integration?",
            `Only install code you trust. This file will run with full access to the Cake backend, including your files and credentials, now and on future starts.\n\n${JSON.stringify(sourcePath)}\nSHA-256: ${fingerprint}`,
          ))
        )
          return yield* failure("Integration installation was not approved.");
        const integration = yield* loadIntegration(source);
        const { id, name, capabilities } = integration;
        const content = yield* Schema.encodeEffect(approval)({
          version: 1,
          path: sourcePath,
          fingerprint,
        }).pipe(Effect.mapError(failure));
        yield* changes.withPermit(
          Effect.gen(function* () {
            if (id === "pi" || installed.has(id) || (yield* registry.has(id)))
              return yield* failure(`Integration ${id} is already installed.`);
            yield* atomicWriteFile(fs, path, snapshot(id), source, (_, cause) => failure(cause));
            yield* atomicWriteFile(fs, path, file(id), content, (_, cause) => failure(cause));
            yield* registry.register(integration).pipe(
              Effect.mapError(failure),
              Effect.tapError(() => fs.remove(file(id)).pipe(Effect.mapError(failure))),
            );
            installed.set(id, {
              id,
              name,
              ...(capabilities ? { capabilities } : null),
              builtin: false,
              path: sourcePath,
            });
            onCommit?.();
          }).pipe(Effect.uninterruptible),
        );
      });

      const remove = Effect.fn("IntegrationPlugins.remove")(function* (
        id: string,
        confirm: Confirm,
        onCommit?: () => void,
      ) {
        if (files._tag === "Failure") return yield* files.failure;
        const entry = installed.get(id);
        if (!entry) return yield* failure(`Integration ${id} is built in or not installed.`);
        if (
          !(yield* confirm(
            "Remove integration?",
            `Sessions using ${id} will be unavailable until you reinstall it. Cake keeps their metadata and does not delete native history.`,
          ))
        )
          return yield* failure("Integration removal was not approved.");
        yield* changes.withPermit(
          Effect.gen(function* () {
            if (installed.get(id) !== entry)
              return yield* failure(`Integration ${id} has changed. Check the list again.`);
            yield* fs.remove(file(id), { force: true }).pipe(Effect.mapError(failure));
            installed.delete(id);
            // Registry removal commits before disposal. Never resurrect code on the
            // next start if disposal reports a failure.
            const cleanup = yield* fs.remove(snapshot(id), { force: true }).pipe(Effect.result);
            const unregister = entry.error === undefined ? registry.remove(id) : Effect.void;
            yield* unregister.pipe(
              Effect.mapError(failure),
              Effect.ensuring(Effect.sync(() => onCommit?.())),
            );
            if (cleanup._tag === "Failure")
              return yield* failure(
                `Removed ${id}; source cleanup failed: ${cleanup.failure.message}`,
              );
          }).pipe(Effect.uninterruptible),
        );
      });
      return IntegrationPlugins.of({ list, install, remove });
    }),
  );
