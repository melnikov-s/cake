import type { FormEvent } from "react";
import { observer } from "r-state-tree/react";
import type { ProjectSessionAttachStore } from "../stores/ProjectSessionAttachStore";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import {
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { LoadingState } from "./ui/loading-state";
import { Select } from "./ui/select";

/** Choose the owner, then the external session. A future discovery list belongs inside the
 * session section and sets the same ID field; the attach call does not change. */
export const AttachSessionDialog = observer(function AttachSessionDialog({
  store,
}: {
  store: ProjectSessionAttachStore;
}) {
  if (!store.projectPath) return null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void store.submit();
  };
  const integrations = store.integrations;
  return (
    <DialogBackdrop
      onClose={() => store.close()}
      aria-labelledby="attach-session-title"
      aria-describedby="attach-session-description"
    >
      <DialogContent className="max-w-[28rem]">
        <form onSubmit={submit} className="grid gap-4" noValidate>
          <DialogHeader>
            <DialogTitle id="attach-session-title">Attach session</DialogTitle>
            <DialogDescription id="attach-session-description">
              Open an existing integration session in {store.projectName}.
            </DialogDescription>
          </DialogHeader>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium text-foreground">Integration</span>
            <Select
              aria-label="Integration"
              value={store.integration}
              disabled={store.busy || integrations.length < 2}
              aria-invalid={store.integrationError ? true : undefined}
              aria-describedby={
                store.integrationError ? "attach-session-integration-error" : undefined
              }
              onChange={(event) => store.setIntegration(event.target.value)}
            >
              {integrations.length === 0 && <option value="">No integrations installed</option>}
              {integrations.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </Select>
            {store.integrationError && (
              <span id="attach-session-integration-error" className="text-xs text-destructive">
                {store.integrationError}
              </span>
            )}
          </label>
          <section aria-label="External session" className="grid gap-1.5">
            <label className="grid gap-1.5">
              <span className="text-xs font-medium text-foreground">Session ID</span>
              <Input
                dictation={false}
                aria-label="Session ID"
                autoFocus
                spellCheck={false}
                autoComplete="off"
                maxLength={4_096}
                placeholder="External session ID"
                value={store.nativeRef}
                disabled={store.busy}
                aria-invalid={store.nativeRefError ? true : undefined}
                aria-describedby={
                  store.nativeRefError ? "attach-session-id-error" : "attach-session-id-help"
                }
                onChange={(event) => store.setNativeRef(event.target.value)}
              />
            </label>
            {store.nativeRefError ? (
              <span id="attach-session-id-error" className="text-xs text-destructive">
                {store.nativeRefError}
              </span>
            ) : (
              <span id="attach-session-id-help" className="text-xs text-muted-foreground">
                Checked with the integration before opening.
              </span>
            )}
          </section>
          {store.error && (
            <Callout variant="error" role="alert">
              {store.error}
            </Callout>
          )}
          <DialogFooter className="mt-1 items-center">
            {store.busy && <LoadingState label="Attaching session" variant="Dots" />}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={store.busy}
              onClick={() => store.close()}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!store.canSubmit}>
              Attach
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </DialogBackdrop>
  );
});
