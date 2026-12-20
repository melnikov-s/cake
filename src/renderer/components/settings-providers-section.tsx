import { observer } from "r-state-tree/react";
import type { ProviderSettingsStore } from "../stores/ProviderSettingsStore";
import { modelEligibility } from "./settings-model-eligibility";
import { Button } from "./ui/button";
import { StatusDot } from "./ui/status-dot";
import { ErrorNotice } from "./error-notice";

export const SettingsProvidersSection = observer(function SettingsProvidersSection({
  providers,
  providerGroups,
}: {
  providers: ProviderSettingsStore;
  providerGroups: ProviderSettingsStore["catalog"]["providerAccounts"];
}) {
  const hasCustom = providers.catalog.integrations.hasCustom;
  const sortedProviderGroups = providerGroups.toSorted(
    (left, right) =>
      Number(right.account?.authenticated ?? right.models.some((model) => model.authenticated)) -
      Number(left.account?.authenticated ?? left.models.some((model) => model.authenticated)),
  );
  return (
    <section className="grid gap-1.5" aria-labelledby="providers-title">
      <header className="flex items-center justify-between gap-3 px-0.5">
        <h2 id="providers-title" className="text-xs font-semibold text-foreground">
          Providers
        </h2>
        <Button
          variant="outline"
          size="sm"
          type="button"
          className="rounded-sm"
          disabled={providers.catalog.loading}
          onClick={() => void providers.catalog.refresh()}
        >
          {providers.catalog.loading ? "Refreshing…" : "Refresh models"}
        </Button>
      </header>
      {providers.catalog.catalogs.map(
        (info) =>
          (hasCustom || info.integration === "pi") &&
          info.error && (
            <ErrorNotice
              key={info.integration}
              title={`Could not load ${info.name}`}
              message={info.error}
            />
          ),
      )}
      {providers.catalog.error && (
        <ErrorNotice title="Could not load models" {...providers.catalog.error} />
      )}
      <div className="divide-y divide-border/60 rounded-lg border border-border/80 bg-card/50">
        {providerGroups.length === 0 ? (
          <p className="px-3.5 py-2.5 text-xs text-muted-foreground">
            {providers.catalog.loading ? "Loading providers…" : "No providers are available."}
          </p>
        ) : (
          sortedProviderGroups.map((provider) => {
            const authenticated =
              provider.account?.authenticated ??
              provider.models.some((model) => model.authenticated);
            const authenticatedModel = provider.models.find((model) => model.authenticated);
            const authSource = authenticatedModel?.authSource ?? provider.account?.authSource;
            const connectionLabel =
              authenticatedModel?.authLabel ??
              provider.account?.authLabel ??
              (authSource === "environment" ? "environment" : undefined);
            const authTypes = [
              ...new Set([
                ...(provider.account?.authTypes ?? []),
                ...provider.models.flatMap((model) => model.authTypes),
              ]),
            ];
            const operation = providers.providerOperation(provider.key);
            return (
              <article
                className="flex flex-wrap items-center justify-between gap-4 px-3.5 py-2.5"
                key={provider.key}
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <span className="grid size-7 shrink-0 place-items-center rounded-sm border border-border bg-card font-mono text-xs font-bold text-accent">
                    {provider.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="min-w-0">
                    <strong className="block truncate text-xs font-medium text-foreground">
                      {provider.integration && `${provider.integration} · `}
                      {provider.name}
                    </strong>
                    {hasCustom && (
                      <small className="block break-words text-xs text-muted-foreground">
                        {provider.models.length && provider.models.every((model) => "type" in model)
                          ? "Pi · Non-chat models"
                          : modelEligibility(providers.catalog, provider.integration)}
                      </small>
                    )}
                    <small className="block truncate text-xs text-muted-foreground">
                      {provider.models.length} {provider.models.length === 1 ? "model" : "models"}
                    </small>
                  </span>
                </div>
                <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                  <StatusDot
                    status={operation ? "running" : authenticated ? "complete" : "pending"}
                  />
                  <span className={authenticated ? "text-foreground font-medium" : ""}>
                    {operation === "login"
                      ? "Connecting…"
                      : operation === "logout"
                        ? "Disconnecting…"
                        : authenticated
                          ? `Connected${connectionLabel ? ` · ${connectionLabel}` : ""}`
                          : "Not connected"}
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  {authenticated ? (
                    authSource === "stored" || authSource === "runtime" ? (
                      <Button
                        variant="outline"
                        size="sm"
                        type="button"
                        className="rounded-sm"
                        disabled={Boolean(operation)}
                        onClick={() => void providers.logout(provider.id, provider.integration)}
                      >
                        {operation === "logout" ? "Disconnecting…" : "Disconnect"}
                      </Button>
                    ) : (
                      <small
                        className="max-w-48 text-right font-mono text-xs text-muted-foreground"
                        title="Remove this credential from its environment or configuration source, then restart Cake."
                      >
                        Remove externally, then restart
                      </small>
                    )
                  ) : (
                    authTypes.map((authType) => (
                      <Button
                        key={authType}
                        variant={authType === "oauth" ? "default" : "outline"}
                        size="sm"
                        type="button"
                        className="rounded-sm"
                        disabled={Boolean(operation)}
                        onClick={() =>
                          void providers.authenticate(provider.id, authType, provider.integration)
                        }
                      >
                        {operation === "login"
                          ? "Connecting…"
                          : authType === "oauth"
                            ? "Connect"
                            : "Add API key"}
                      </Button>
                    ))
                  )}
                </div>
                {providers.authNotices[provider.key] && (
                  <div className="w-full basis-full break-all rounded-sm border border-border bg-card p-3 text-xs text-foreground">
                    {providers.authNotices[provider.key]?.type === "auth_url" ? (
                      <>
                        <p className="mb-2 break-normal">
                          {providers.authNotices[provider.key]?.instructions ??
                            "Complete sign-in on this device. If redirected to a server callback URL, paste that URL into the authentication form."}
                        </p>
                        <p className="select-text font-mono">
                          {providers.authNotices[provider.key]?.url}
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          type="button"
                          className="mt-2 rounded-sm"
                          onClick={() =>
                            void providers.openAuthUrl(
                              providers.authNotices[provider.key]?.url ?? "",
                            )
                          }
                        >
                          Open sign-in page on this device
                        </Button>
                      </>
                    ) : providers.authNotices[provider.key]?.type === "device_code" ? (
                      <>
                        <p className="mb-2">
                          Open the verification page on this device and enter this code:
                        </p>
                        <p className="select-text font-mono">
                          {providers.authNotices[provider.key]?.userCode}
                        </p>
                        <p className="select-text font-mono">
                          {providers.authNotices[provider.key]?.verificationUri}
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          type="button"
                          className="mt-2 rounded-sm"
                          onClick={() =>
                            void providers.openAuthUrl(
                              providers.authNotices[provider.key]?.verificationUri ?? "",
                            )
                          }
                        >
                          Open verification page on this device
                        </Button>
                      </>
                    ) : (
                      <p className="select-text">{providers.authNotices[provider.key]?.message}</p>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>
    </section>
  );
});
