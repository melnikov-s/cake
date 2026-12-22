import { useEffect, useState } from "react";
import { observer } from "r-state-tree/react";
import type { ModelCatalogStore } from "../stores/ModelCatalogStore";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Switch } from "./ui/switch";
import { ErrorNotice } from "./error-notice";
import { IntegrationIconPicker } from "./integration-icon-picker";
import { IntegrationIcon } from "./ui/integration-icon";

export const SettingsIntegrationsSection = observer(function SettingsIntegrationsSection({
  catalog,
  browserMode,
}: {
  browserMode: boolean;
  catalog: ModelCatalogStore;
}) {
  const { integrations } = catalog;
  const [path, setPath] = useState("");
  // Only asking a built-in tells whether the program it needs is here, and whose account it
  // uses. Without one that is on, this page contacts nothing, so it can manage a broken one.
  const builtinOn = integrations.entries.some((entry) => entry.enabled === true);
  useEffect(() => {
    if (builtinOn) void catalog.revalidate();
  }, [catalog, builtinOn]);
  const running = (entry: (typeof integrations.entries)[number]) =>
    entry.id !== "pi" && entry.enabled !== false && !entry.error;
  return (
    <section className="grid gap-1.5" aria-labelledby="installed-integrations">
      <h2 id="installed-integrations" className="px-0.5 text-xs font-semibold text-foreground">
        Installed integrations
      </h2>
      <div className="divide-y divide-border/60 rounded-lg border border-border/80 bg-card/50">
        {integrations.entries.map((entry) => (
          <article key={entry.id} className="flex items-center gap-3 px-3.5 py-2.5 text-xs">
            {/* Pi is the default, so its sessions carry no icon. */}
            <div className="grid size-7 shrink-0 place-items-center">
              {entry.id !== "pi" &&
                (browserMode ? (
                  <IntegrationIcon integration={entry} decorative className="size-6 rounded-md" />
                ) : (
                  <IntegrationIconPicker integrations={integrations} entry={entry} />
                ))}
            </div>
            <div className="min-w-0 flex-1">
              <strong className="font-medium">{entry.name}</strong>
              {!entry.builtin && (
                <span className="ml-2 font-mono text-muted-foreground">{entry.id}</span>
              )}
              {entry.description && (
                <p className="break-words text-muted-foreground">{entry.description}</p>
              )}
              {entry.path && (
                <p className="select-text break-all text-muted-foreground">{entry.path}</p>
              )}
              {entry.replacesBuiltin && (
                <p className="break-words text-muted-foreground">
                  Cake includes its own {entry.replacesBuiltin} with this ID. Remove this one to use
                  it.
                </p>
              )}
              {entry.error && (
                <p className="break-words text-destructive">Unavailable: {entry.error}</p>
              )}
              {entry.iconError && !entry.iconChosen && (
                <p className="break-words text-muted-foreground">
                  Its own icon can’t be shown. {entry.iconError}
                </p>
              )}
              {running(entry) && catalog.account(entry.id) && (
                <p className="break-words text-muted-foreground">
                  Account: {catalog.account(entry.id)}
                </p>
              )}
              {running(entry) && catalog.problem(entry.id) && (
                <div role="status" className="mt-1.5 grid justify-items-start gap-1.5">
                  <p className="select-text break-words text-destructive">
                    {catalog.problem(entry.id)}
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={catalog.loading}
                    onClick={() => void catalog.reload()}
                  >
                    Check again
                  </Button>
                </div>
              )}
            </div>
            {entry.enabled !== undefined ? (
              <div className="flex shrink-0 items-center gap-2 text-muted-foreground">
                <span aria-hidden={!browserMode}>{entry.enabled ? "On" : "Off"}</span>
                {!browserMode && (
                  <Switch
                    checked={entry.enabled}
                    disabled={integrations.saving}
                    aria-label={entry.name}
                    onCheckedChange={(enabled) =>
                      void integrations.setEnabled({ id: entry.id, enabled })
                    }
                  />
                )}
              </div>
            ) : entry.builtin ? (
              <span className="text-muted-foreground">Built in</span>
            ) : (
              !browserMode && (
                <div className="flex shrink-0 gap-2">
                  {entry.path && (
                    // Re-reads the recorded source; the backend confirms its path and SHA-256.
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={integrations.saving}
                      aria-label={`Update ${entry.id}`}
                      onClick={() => void integrations.update({ id: entry.id })}
                    >
                      Update
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={integrations.saving}
                    aria-label={`Remove ${entry.id}`}
                    onClick={() => void integrations.change({ id: entry.id })}
                  >
                    Remove
                  </Button>
                </div>
              )
            )}
          </article>
        ))}
        {browserMode ? (
          <p className="px-3.5 py-2.5 text-xs text-muted-foreground">
            Use Cake desktop to turn on, install, update or remove integrations.
          </p>
        ) : (
          <form
            className="grid gap-2 px-3.5 py-2.5"
            onSubmit={async (event) => {
              event.preventDefault();
              if (path.trim() && (await integrations.change({ path: path.trim() }))) setPath("");
            }}
          >
            <label htmlFor="integration-path" className="text-xs font-medium">
              Integration path
            </label>
            <div className="flex flex-wrap gap-2">
              <Input
                id="integration-path"
                className="min-w-40 flex-1 font-mono text-xs"
                value={path}
                onChange={(event) => setPath(event.target.value)}
                disabled={integrations.saving}
                placeholder="/path/to/integration.ts"
              />
              <Button size="sm" type="submit" disabled={!path.trim() || integrations.saving}>
                Install integration
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Only install TypeScript files you trust. They run with Cake’s access to files,
              credentials and the network.
            </p>
          </form>
        )}
      </div>
      {integrations.error && <ErrorNotice title="Integration error" {...integrations.error} />}
    </section>
  );
});
