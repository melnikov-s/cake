import { createHash } from "node:crypto";
import { Context, Effect, FileSystem, Layer, Option, Path, Schema, Semaphore } from "effect";
import type { IntegrationIcon } from "../../../contracts/integrations/icons";
import type {
  IntegrationPluginError,
  IntegrationPluginInfo,
  SetIntegrationEnabled,
  UpdateIntegration,
} from "../../../contracts/integrations/plugins";
import type { CakeIntegration } from "../../../integration-sdk";
import { atomicWriteFile } from "../../storage/internal/atomicFile";
import { makeBuiltinChoices } from "../builtin/builtinChoices";
import { builtinIntegrations, type BuiltinIntegration } from "../builtin/builtinIntegrations";
import { IntegrationRegistry } from "../IntegrationRegistry";
import { makeIconChoices, unusableIcon, usableIcon } from "./integrationIcons";
import {
  failure,
  loadBuiltin,
  loadIntegration,
  pluginId,
  type LoadedIntegration,
} from "./loadIntegration";

type Confirm = (title: string, message: string) => Effect.Effect<boolean, IntegrationPluginError>;
type Change<Input> = (
  value: Input,
  confirm: Confirm,
  onCommit?: () => void,
) => Effect.Effect<void, IntegrationPluginError>;

export class IntegrationPlugins extends Context.Service<
  IntegrationPlugins,
  {
    readonly list: () => Effect.Effect<readonly IntegrationPluginInfo[], IntegrationPluginError>;
    readonly install: Change<string>;
    /** Re-approve the source and swap the running instance without unregistering it. */
    readonly update: Change<UpdateIntegration>;
    readonly remove: Change<string>;
    /** Turn a built-in integration on or off. Asks first only if open sessions would close. */
    readonly setEnabled: Change<SetIntegrationEnabled>;
    /** Choose the icon of a listed integration, on or off. `null` returns to its own. */
    readonly setIcon: (
      id: string,
      icon: IntegrationIcon | null,
    ) => Effect.Effect<void, IntegrationPluginError>;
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
const trust =
  "will run with full access to the Cake backend, including your files and credentials, now and on future starts.";

/** Sessions receive the same private directory as `initialize`. */
const withDataDir = (integration: CakeIntegration, dataDir: string): CakeIntegration => {
  const { open, create } = integration;
  return {
    ...integration,
    open: (request) => open({ ...request, dataDir }),
    ...(create ? { create: (request) => create({ ...request, dataDir }) } : null),
  };
};
const info = (integration: LoadedIntegration, path: string): IntegrationPluginInfo => ({
  id: integration.id,
  name: integration.name,
  ...(integration.icon ? { icon: integration.icon } : null),
  ...(integration.iconError ? { iconError: integration.iconError } : null),
  ...(integration.capabilities ? { capabilities: integration.capabilities } : null),
  builtin: false,
  path,
});

/** `stateDirectory` holds approved snapshots, which built-ins are on and chosen icons; `dataDirectory` holds
 * each integration's private writable `<id>` directory, which update, removal and turning a
 * built-in off never delete. */
export const IntegrationPluginsLive = (
  stateDirectory: string,
  dataDirectory: string,
  builtins: readonly BuiltinIntegration[] = builtinIntegrations,
) =>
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
      const choices = makeBuiltinChoices(
        fs,
        path,
        path.join(stateDirectory, "builtin-integrations.json"),
      );
      const icons = yield* makeIconChoices(
        fs,
        path,
        path.join(stateDirectory, "integration-icons.json"),
      );
      const withChosenIcon = (entry: IntegrationPluginInfo): IntegrationPluginInfo => {
        const icon = icons.get(entry.id);
        return icon ? { ...entry, icon, iconChosen: true } : entry;
      };
      /** Built-ins that are on. While an ID is absent, none of that built-in's code has run. */
      const on = new Map<string, Pick<IntegrationPluginInfo, "capabilities" | "error">>();
      const builtin = (id: string) => builtins.find((entry) => entry.id === id);
      const explainOff = ({ id, name }: BuiltinIntegration) =>
        registry.explainMissing(
          id,
          `${name} is turned off. Turn it on in Settings → Integrations to use it.`,
        );

      // Integrations may keep credentials here, so only the backend user may read it.
      const provision = (id: string) => {
        const dataDir = path.join(dataDirectory, id);
        return fs
          .makeDirectory(dataDir, { recursive: true, mode: 0o700 })
          .pipe(
            Effect.andThen(fs.chmod(dataDir, 0o700)),
            Effect.as(dataDir),
            Effect.mapError(failure),
          );
      };
      /** A loaded instance that will not be registered. */
      const discard = (integration: CakeIntegration) =>
        Effect.tryPromise(async () => integration.dispose?.()).pipe(Effect.ignore);
      /** Runs between load and registration on install, start and update. */
      const prepare = Effect.fn("IntegrationPlugins.prepare")(function* (
        integration: CakeIntegration,
      ) {
        const dataDir = yield* provision(integration.id);
        const initialize = integration.initialize;
        if (initialize)
          yield* Effect.tryPromise({
            try: async () => initialize({ dataDir }),
            catch: (error) =>
              failure(
                `Integration ${integration.id} failed to initialize: ${error instanceof Error ? error.message : String(error)}`,
              ),
          }).pipe(Effect.tapError(() => discard(integration)));
        return withDataDir(integration, dataDir);
      });

      // A bad plugin cannot prevent Pi or other integrations from starting. Retain the
      // failed registration so the user can remove or update it without losing session bindings.
      const restore = Effect.fn("IntegrationPlugins.restore")(function* (id: string) {
        let sourcePath: string | undefined;
        yield* Effect.gen(function* () {
          const content = yield* fs.readFileString(file(id));
          const saved = yield* Schema.decodeUnknownEffect(approval)(content).pipe(
            Effect.mapError(() => failure(`Invalid integration file: ${file(id)}`)),
          );
          sourcePath = saved.path;
          const source = yield* fs.readFileString(snapshot(id));
          if (digest(source) !== saved.fingerprint)
            return yield* failure(
              `Integration ${id} differs from the approved source. Update or reinstall it.`,
            );
          const integration = yield* loadIntegration(source);
          if (integration.id !== id)
            return yield* failure(`Expected integration ${id}, got ${integration.id}`);
          const ready = yield* prepare(integration);
          yield* registry.register(ready).pipe(Effect.tapError(() => discard(ready)));
          installed.set(id, info(integration, saved.path));
        }).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              installed.set(id, {
                id,
                name: id,
                builtin: false,
                ...(sourcePath ? { path: sourcePath } : null),
                error: error.message,
              });
            }),
          ),
        );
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
          yield* restore(id);
        }
      }

      /** The only path that evaluates a built-in's code. */
      const start = Effect.fn("IntegrationPlugins.startBuiltin")(function* (
        definition: BuiltinIntegration,
        commit: Effect.Effect<void, IntegrationPluginError>,
      ) {
        const { id } = definition;
        const integration = yield* loadBuiltin(definition);
        const ready = yield* prepare(integration);
        yield* commit.pipe(
          Effect.andThen(registry.register(ready).pipe(Effect.mapError(failure))),
          Effect.tapError(() => discard(ready)),
          Effect.uninterruptible,
        );
        const { capabilities } = integration;
        on.set(id, capabilities ? { capabilities } : {});
      });
      const saved = yield* choices.read().pipe(Effect.result);
      const chosen = new Set(saved._tag === "Success" ? saved.success : []);
      // Unreadable choices never turn anything on. The next choice replaces the file.
      let unreadable = saved._tag === "Failure" ? { error: saved.failure.message } : undefined;
      const choose = Effect.fn("IntegrationPlugins.choose")(function* (
        id: string,
        enabled: boolean,
      ) {
        const next = new Set(chosen);
        if (enabled) next.add(id);
        else next.delete(id);
        yield* choices.write(next);
        if (enabled) chosen.add(id);
        else chosen.delete(id);
        unreadable = undefined;
      });
      for (const definition of builtins) {
        const { id, name } = definition;
        // The user's own integration already owns this ID and its sessions.
        if (installed.has(id)) continue;
        yield* explainOff(definition);
        const readHistory = definition.readHistory;
        if (readHistory)
          yield* registry.keepReadable(id, () => readHistory(path.join(dataDirectory, id)));
        if (!chosen.has(id)) continue;
        yield* start(definition, Effect.void).pipe(
          Effect.catch(({ message }) => {
            on.set(id, { error: message });
            return registry.explainMissing(id, `${name} could not start: ${message}`);
          }),
        );
      }

      const list = Effect.fn("IntegrationPlugins.list")(function* () {
        if (files._tag === "Failure") return yield* files.failure;
        const permanent = (yield* registry.list()).filter(
          ({ id }) => !installed.has(id) && !builtin(id),
        );
        return [
          ...permanent.map(({ id, name, capabilities }) => ({
            id,
            name,
            ...(capabilities ? { capabilities } : null),
            builtin: true,
          })),
          ...builtins
            .filter(({ id }) => !installed.has(id))
            .map(({ id, name, agentName, description, icon, readHistory }) =>
              withChosenIcon({
                id,
                name,
                ...(agentName ? { agentName } : null),
                description,
                ...(icon ? { icon } : null),
                builtin: true,
                ...(readHistory ? { readable: true } : null),
                enabled: on.has(id),
                ...(on.get(id) ?? unreadable),
              }),
            ),
          ...Array.from(installed.values(), (entry) => {
            const replaced = builtin(entry.id);
            return withChosenIcon(replaced ? { ...entry, replacesBuiltin: replaced.name } : entry);
          }),
        ];
      }, changes.withPermit);

      // Approval applies to exactly these bytes, even if an editor replaces the file
      // while the user decides. Never evaluate code to populate the prompt.
      const read = Effect.fn("IntegrationPlugins.read")(function* (sourcePath: string) {
        if (!path.isAbsolute(sourcePath) || path.extname(sourcePath) !== ".ts")
          return yield* failure("Choose an absolute path to a TypeScript (.ts) integration.");
        const stat = yield* fs.stat(sourcePath).pipe(Effect.mapError(failure));
        if (stat.type !== "File") return yield* failure("Choose a regular TypeScript file.");
        const source = yield* fs.readFileString(sourcePath).pipe(Effect.mapError(failure));
        return { source, fingerprint: digest(source) };
      });
      const record = (sourcePath: string, fingerprint: string) =>
        Schema.encodeEffect(approval)({ version: 1, path: sourcePath, fingerprint }).pipe(
          Effect.mapError(failure),
        );

      const install = Effect.fn("IntegrationPlugins.install")(function* (
        sourcePath: string,
        confirm: Confirm,
        onCommit?: () => void,
      ) {
        if (files._tag === "Failure") return yield* files.failure;
        const { source, fingerprint } = yield* read(sourcePath);
        if (
          !(yield* confirm(
            "Install integration?",
            `Only install code you trust. This file ${trust}\n\n${JSON.stringify(sourcePath)}\nSHA-256: ${fingerprint}`,
          ))
        )
          return yield* failure("Integration installation was not approved.");
        const integration = yield* loadIntegration(source);
        const { id } = integration;
        const content = yield* record(sourcePath, fingerprint);
        yield* changes.withPermit(
          Effect.gen(function* () {
            if (builtin(id) && !installed.has(id))
              return yield* failure(
                `${id} is the ID of an integration built into Cake. Choose a different ID.`,
              );
            if (id === "pi" || installed.has(id) || (yield* registry.has(id)))
              return yield* failure(`Integration ${id} is already installed.`);
            const ready = yield* prepare(integration);
            yield* Effect.gen(function* () {
              yield* atomicWriteFile(fs, path, snapshot(id), source, (_, cause) => failure(cause));
              yield* atomicWriteFile(fs, path, file(id), content, (_, cause) => failure(cause));
              yield* registry.register(ready).pipe(
                Effect.mapError(failure),
                Effect.tapError(() => fs.remove(file(id)).pipe(Effect.mapError(failure))),
              );
              installed.set(id, info(integration, sourcePath));
              onCommit?.();
            }).pipe(
              Effect.tapError(() => discard(ready)),
              Effect.uninterruptible,
            );
          }),
        );
      });

      const update = Effect.fn("IntegrationPlugins.update")(function* (
        { id, path: requested }: UpdateIntegration,
        confirm: Confirm,
        onCommit?: () => void,
      ) {
        if (files._tag === "Failure") return yield* files.failure;
        const entry = installed.get(id);
        if (!entry) return yield* failure(`Integration ${id} is built in or not installed.`);
        const sourcePath = requested ?? entry.path;
        if (!sourcePath)
          return yield* failure(`Integration ${id} has no recorded source. Choose its .ts file.`);
        const { source, fingerprint } = yield* read(sourcePath);
        const active = yield* registry.activeSessions(id);
        const reconnect = active
          ? `\n\n${active} active session${active === 1 ? "" : "s"} will reconnect.`
          : "";
        if (
          !(yield* confirm(
            "Update integration?",
            `Only install code you trust. This file replaces ${id} and ${trust}${reconnect}\n\n${JSON.stringify(sourcePath)}\nSHA-256: ${fingerprint}`,
          ))
        )
          return yield* failure("Integration update was not approved.");
        // Nothing below may touch the running instance until the new one is ready.
        const next = yield* loadIntegration(source);
        if (next.id !== id)
          return yield* failure(
            `Expected integration ${id}, got ${next.id}. Install a different ID separately.`,
          );
        const content = yield* record(sourcePath, fingerprint);
        yield* changes.withPermit(
          Effect.gen(function* () {
            if (installed.get(id) !== entry)
              return yield* failure(`Integration ${id} has changed. Check the list again.`);
            const ready = yield* prepare(next);
            yield* Effect.gen(function* () {
              const previous = yield* fs.readFileString(snapshot(id)).pipe(Effect.option);
              const write = (target: string, value: string) =>
                atomicWriteFile(fs, path, target, value, (_, cause) => failure(cause));
              yield* write(snapshot(id), source);
              // Keep the old snapshot paired with its still-valid approval.
              yield* write(file(id), content).pipe(
                Effect.tapError(() =>
                  Option.isSome(previous)
                    ? write(snapshot(id), previous.value).pipe(Effect.ignore)
                    : Effect.void,
                ),
              );
            }).pipe(
              Effect.tapError(() => discard(ready)),
              Effect.uninterruptible,
            );
            installed.set(id, info(next, sourcePath));
            // The swap commits before old sessions close and the old instance is
            // disposed. A disposal failure is reported, never rolled back.
            yield* registry
              .replace(ready)
              .pipe(
                Effect.mapError(failure),
                Effect.ensuring(Effect.sync(() => onCommit?.())),
                Effect.uninterruptible,
              );
          }),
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
            `Sessions using ${id} will be unavailable until you reinstall it. Cake keeps their metadata, its data directory and native history.`,
          ))
        )
          return yield* failure("Integration removal was not approved.");
        yield* changes.withPermit(
          Effect.gen(function* () {
            if (installed.get(id) !== entry)
              return yield* failure(`Integration ${id} has changed. Check the list again.`);
            yield* fs.remove(file(id), { force: true }).pipe(Effect.mapError(failure));
            installed.delete(id);
            const replaced = builtin(id);
            if (replaced) yield* explainOff(replaced);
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

      const setEnabled = Effect.fn("IntegrationPlugins.setEnabled")(function* (
        { id, enabled }: SetIntegrationEnabled,
        confirm: Confirm,
        onCommit?: () => void,
      ) {
        const definition = builtin(id);
        if (!definition)
          return yield* failure(
            `${id} is not a built-in integration that can be turned on or off.`,
          );
        const { name } = definition;
        const active = enabled || !on.has(id) ? 0 : yield* registry.activeSessions(id);
        if (
          active &&
          !(yield* confirm(
            `Turn off ${name}?`,
            `${active} open session${active === 1 ? "" : "s"} will close and any reply in progress will stop. Cake keeps the sessions and their history.`,
          ))
        )
          return yield* failure(`${name} was left on.`);
        yield* changes.withPermit(
          Effect.gen(function* () {
            if (installed.has(id))
              return yield* failure(
                `An installed integration already uses the ID ${id}. Remove it to use the built-in ${name}.`,
              );
            const current = on.get(id);
            if (enabled) {
              if (current && current.error === undefined) return;
              yield* start(definition, choose(id, true));
              onCommit?.();
              return;
            }
            if (!current) return;
            yield* Effect.gen(function* () {
              yield* choose(id, false);
              on.delete(id);
              yield* explainOff(definition);
              // The saved choice stands even if closing sessions or disposal reports a failure.
              const stop = current.error === undefined ? registry.remove(id) : Effect.void;
              yield* stop.pipe(
                Effect.mapError(failure),
                Effect.ensuring(Effect.sync(() => onCommit?.())),
              );
            }).pipe(Effect.uninterruptible);
          }),
        );
      });
      const setIcon = Effect.fn("IntegrationPlugins.setIcon")(function* (
        id: string,
        icon: IntegrationIcon | null,
      ) {
        if (!installed.has(id) && !builtin(id))
          return yield* failure(
            id === "pi" ? "Pi sessions show no icon." : `Integration ${id} is not installed.`,
          );
        const usable = icon && usableIcon(icon);
        if (usable === undefined) return yield* failure(`Can’t use this icon. ${unusableIcon}`);
        yield* icons.set(id, usable);
      }, changes.withPermit);
      return IntegrationPlugins.of({ list, install, update, remove, setEnabled, setIcon });
    }),
  );
