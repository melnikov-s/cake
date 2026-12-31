import type { IntegrationCatalogInfo } from "../../contracts/models/catalog";
import { IntegrationsStore } from "./IntegrationsStore";
import { Store, batch, child, createStore, observable } from "r-state-tree";
import type { ModelOption } from "../../contracts/conversations/session-contract";
import type { NonChatModel } from "../../contracts/models/non-chat-model-catalog";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

/** Permanent chat pickers never start or wait on plugin discovery, including when
 * the ordinary directory is already loading. Re-read local Pi on each picker open. */
class CoordinatorModelCatalogStore extends Store {
  readonly models: ModelOption[] = observable([]);
  error: ReturnType<typeof describeError> | undefined;
  private pending: Promise<void> | undefined;

  ensureLoaded() {
    return (this.pending ??= this.load().finally(() => {
      this.pending = undefined;
    }));
  }

  /** The backend's directory changed. A read already running may predate that change. */
  invalidate() {
    if (!this.pending && this.models.length === 0 && !this.error) return;
    void Promise.resolve(this.pending).then(() =>
      this.signal.aborted ? undefined : this.ensureLoaded(),
    );
  }

  private async load() {
    this.error = undefined;
    try {
      const rows = await ClientContext.consume(this)!.models.coordinatorList({
        signal: this.signal,
      });
      if (!this.signal.aborted)
        this.models.splice(
          0,
          this.models.length,
          ...rows.filter((row) => (row.integration ?? "pi") === "pi"),
        );
    } catch (error) {
      if (!this.signal.aborted) this.error = describeError(error);
    }
  }
}

/** Window-owned directory catalog. Runtime capabilities stay on each Conversation. */
export class ModelCatalogStore extends Store {
  @child get coordinator(): CoordinatorModelCatalogStore {
    return createStore(CoordinatorModelCatalogStore);
  }

  get coordinatorModelsByProvider() {
    return this.groupModels(this.coordinator.models);
  }

  @child get integrations(): IntegrationsStore {
    return createStore(IntegrationsStore);
  }

  readonly catalogs: IntegrationCatalogInfo[] = observable([]);
  readonly models: ModelOption[] = observable([]);
  readonly nonChatModels: NonChatModel[] = observable([]);
  loading = true;
  error: ReturnType<typeof describeError> | undefined;
  private loaded = false;
  private pending: Promise<void> | undefined;
  private request: AbortController | undefined;
  /** The backend's directory changed after the running read may have started. */
  private outdated = false;

  get client() {
    return ClientContext.consume(this)!;
  }

  get modelsByProvider() {
    return this.groupsFor("pi");
  }

  groupsFor(integration: string) {
    return this.groupModels(
      this.models.filter((model) => (model.integration ?? "pi") === integration),
    );
  }

  /** Why an integration has no models, for a place that already names it. */
  problem(integration: string) {
    const error = this.catalogs.find((info) => info.integration === integration)?.error;
    const owner = `${integration}: `;
    return error?.startsWith(owner) ? error.slice(owner.length) : error;
  }

  /** The account an integration uses, as it describes it. */
  account(integration: string) {
    return this.catalogs
      .find((info) => info.integration === integration)
      ?.providers.find((provider) => provider.authenticated && provider.authLabel)?.authLabel;
  }

  get providerAccounts() {
    const owners = new Set([
      "pi",
      ...this.models.map((model) => model.integration ?? "pi"),
      ...this.catalogs.map((info) => info.integration),
    ]);
    return [...owners].flatMap((owner) => {
      const groups = owner === "pi" ? this.allModelsByProvider : this.groupsFor(owner);
      const providers = this.catalogs.find((info) => info.integration === owner)?.providers ?? [];
      const ids = new Set([
        ...groups.map((group) => group.id),
        ...providers.map((provider) => provider.id),
      ]);
      return [...ids].map((id) => {
        const group = groups.find((item) => item.id === id);
        const account = providers.find((provider) => provider.id === id);
        return {
          id,
          name: group?.name ?? account?.name ?? id,
          models: group?.models ?? [],
          account,
          integration: owner === "pi" ? undefined : owner,
          key: owner === "pi" ? id : JSON.stringify([owner, id]),
        };
      });
    });
  }

  /** Pi's classifiers that are ready to use. */
  get classifiersByProvider() {
    return this.groupModels(
      this.nonChatModels.filter(
        (model) =>
          model.type === "classifier" &&
          (model.integration ?? "pi") === "pi" &&
          model.available &&
          !model.unavailable,
      ),
    );
  }

  get allModelsByProvider() {
    return this.groupModels([
      ...this.models.filter((model) => (model.integration ?? "pi") === "pi"),
      ...this.nonChatModels.filter((model) => (model.integration ?? "pi") === "pi"),
    ]);
  }

  /** The backend's directory changed. The running read repeats rather than being canceled,
   * so a refresh keeps its error and a burst of changes costs one extra read. */
  invalidate() {
    if (this.pending) this.outdated = true;
    else if (this.request) void this.reload();
  }

  /** Read again when Settings shows models: another program may have changed Pi's files. */
  revalidate(): Promise<void> {
    if (this.loaded && !this.pending) return this.reload();
    return this.ensureLoaded();
  }

  /** Share initial loading; picker opens never retain or reload a private copy. */
  ensureLoaded(): Promise<void> {
    if (this.pending) return this.pending;
    if (this.loaded || this.signal.aborted) return Promise.resolve();
    return Promise.all([this.integrations.load(), this.reload()]).then(() => undefined);
  }

  /** Re-read after an authority change such as provider login or logout. */
  reload() {
    return this.load(false);
  }

  /** Refresh the authority and its projection as one take-latest operation. */
  refresh() {
    return this.load(true);
  }

  private load(refresh: boolean): Promise<void> {
    if (this.signal.aborted) return Promise.resolve();
    this.request?.abort();
    const request = new AbortController();
    this.request = request;
    const signal = AbortSignal.any([this.signal, request.signal]);
    // Re-reading a catalog that is already on screen is not worth a loading state.
    if (refresh || !this.loaded) {
      this.loading = true;
      this.error = undefined;
    }
    const pending = Promise.resolve().then(async () => {
      try {
        if (signal.aborted) return;
        // Provider shards can update independently. Re-read successful shards
        // even when the refresh reports a failure from another provider.
        let refreshError: ReturnType<typeof describeError> | undefined;
        if (refresh) {
          try {
            await this.client.models.refresh({ signal });
          } catch (error) {
            refreshError = describeError(error);
          }
        }
        let readError: ReturnType<typeof describeError> | undefined;
        do {
          if (signal.aborted) return;
          this.outdated = false;
          readError = await this.read(signal);
        } while (this.outdated);
        if (signal.aborted) return;
        batch(() => {
          this.loaded = !readError;
          this.error = refreshError ?? readError;
        });
      } catch (error) {
        if (!signal.aborted) this.error = describeError(error);
      } finally {
        if (!signal.aborted) {
          this.loading = false;
          this.pending = undefined;
        }
      }
    });
    this.pending = pending;
    return pending;
  }

  /** Each list is shown as soon as it arrives; neither waits for, or fails with, the other. */
  private async read(signal: AbortSignal) {
    let catalogs: readonly IntegrationCatalogInfo[] = [];
    const results = await Promise.allSettled([
      this.client.models
        .list({
          signal,
          onIntegrations: (entries) => {
            catalogs = entries;
          },
        })
        .then((models) => {
          if (signal.aborted) return;
          batch(() => {
            this.catalogs.splice(0, this.catalogs.length, ...catalogs);
            this.models.splice(0, this.models.length, ...models);
          });
        }),
      this.client.nonChatModels.list({ signal }).then((models) => {
        if (!signal.aborted) this.nonChatModels.splice(0, this.nonChatModels.length, ...models);
      }),
    ]);
    const failed = results.find((result) => result.status === "rejected");
    return failed && describeError(failed.reason);
  }

  private groupModels<M extends ModelOption | NonChatModel>(models: readonly M[]) {
    const groups = new Map<string, { name: string; models: M[] }>();
    for (const model of models) {
      const group = groups.get(model.provider) ?? { name: model.providerName, models: [] };
      group.models.push(model);
      groups.set(model.provider, group);
    }
    return [...groups.entries()].map(([id, group]) => ({ id, ...group }));
  }
}
