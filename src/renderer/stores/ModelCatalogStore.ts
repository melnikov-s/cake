import type { IntegrationCatalogInfo } from "../../contracts/models/catalog";
import { IntegrationsStore } from "./IntegrationsStore";
import { Store, batch, child, createStore, observable } from "r-state-tree";
import type { ModelOption } from "../../contracts/conversations/session-contract";
import type { PiNonChatModel } from "../../contracts/pi/model-data";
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
  readonly nonChatModels: PiNonChatModel[] = observable([]);
  loading = true;
  error: ReturnType<typeof describeError> | undefined;
  private loaded = false;
  private pending: Promise<void> | undefined;
  private request: AbortController | undefined;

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

  get allModelsByProvider() {
    return this.groupModels([
      ...this.models.filter((model) => (model.integration ?? "pi") === "pi"),
      ...this.nonChatModels,
    ]);
  }

  invalidate() {
    if (this.loaded || this.pending) void this.reload();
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
    this.loading = true;
    this.error = undefined;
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
        if (signal.aborted) return;
        let catalogs: readonly IntegrationCatalogInfo[] = [];
        const [models, nonChatModels] = await Promise.allSettled([
          this.client.models.list({
            signal,
            onIntegrations: (entries) => {
              catalogs = entries;
            },
          }),
          this.client.nonChatModels.list({ signal }),
        ]);
        if (signal.aborted) return;
        batch(() => {
          if (models.status === "fulfilled") {
            this.catalogs.splice(0, this.catalogs.length, ...catalogs);
            this.models.splice(0, this.models.length, ...models.value);
          }
          if (nonChatModels.status === "fulfilled")
            this.nonChatModels.splice(0, this.nonChatModels.length, ...nonChatModels.value);
          this.loaded = models.status === "fulfilled" && nonChatModels.status === "fulfilled";
          if (refreshError) this.error = refreshError;
          else if (models.status === "rejected") this.error = describeError(models.reason);
          else if (nonChatModels.status === "rejected")
            this.error = describeError(nonChatModels.reason);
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

  private groupModels<M extends ModelOption | PiNonChatModel>(models: readonly M[]) {
    const groups = new Map<string, { name: string; models: M[] }>();
    for (const model of models) {
      const group = groups.get(model.provider) ?? { name: model.providerName, models: [] };
      group.models.push(model);
      groups.set(model.provider, group);
    }
    return [...groups.entries()].map(([id, group]) => ({ id, ...group }));
  }
}
