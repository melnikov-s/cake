import { observer } from "r-state-tree/react";
import type { DesktopSharingSettingsStore } from "../stores/DesktopSharingSettingsStore";
import type { PasskeySettingsStore } from "../stores/PasskeySettingsStore";
import { SettingsRow } from "./settings/settings-row";
import { SettingsGroup, SettingsSection } from "./settings/settings-section";
import { Badge } from "./ui/badge";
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
import { MetaList } from "./ui/meta-list";
import { QrCode } from "./ui/qr-code";
import { ShortTime } from "./ui/short-time";

const AddDevice = observer(function AddDevice({ store }: { store: PasskeySettingsStore }) {
  const { adding, added, codeEnded } = store;
  if (!adding) return null;
  const { setup } = adding;
  return (
    <DialogBackdrop
      aria-labelledby="add-device-title"
      aria-describedby="add-device-text"
      onClose={() => void store.closeAdding()}
    >
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle id="add-device-title">
            {added ? `${added.name} added` : "Add a device"}
          </DialogTitle>
          <DialogDescription id="add-device-text" role="status">
            {added
              ? "It can now sign in to Cake and control this computer."
              : codeEnded
                ? "This code no longer works."
                : `Scan this code with the device’s camera.${setup ? ` It opens ${new URL(setup.url).host}. Create a passkey there.` : ""}`}
          </DialogDescription>
        </DialogHeader>
        {setup && !added && !codeEnded && (
          <div className="mt-4 grid justify-items-center gap-2 text-center text-xs text-muted-foreground">
            <QrCode value={setup.url} label="Code that adds one device" />
            <p>
              Works once, until <ShortTime at={setup.expires} />. Don’t share it: whoever scans it
              can control this computer.
            </p>
          </div>
        )}
        <DialogFooter>
          {added ? (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void store.closeAdding();
                  store.edit(added.id);
                }}
              >
                Rename
              </Button>
              <Button size="sm" autoFocus onClick={() => void store.closeAdding()}>
                Done
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" size="sm" onClick={() => void store.closeAdding()}>
                {codeEnded ? "Close" : "Cancel"}
              </Button>
              {codeEnded && (
                <Button size="sm" disabled={store.pending} onClick={() => void store.add()}>
                  Show a new code
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
});

const RenamePasskey = observer(function RenamePasskey({ store }: { store: PasskeySettingsStore }) {
  const { editing } = store;
  if (!editing) return null;
  return (
    <DialogBackdrop aria-labelledby="rename-passkey-title" onClose={() => store.cancelEditing()}>
      <DialogContent className="max-w-sm">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void store.saveName();
          }}
        >
          <DialogTitle id="rename-passkey-title">Rename passkey</DialogTitle>
          <Input
            aria-label="Passkey name"
            className="mt-4"
            autoFocus
            dictation={false}
            maxLength={64}
            value={editing.name}
            onChange={(event) => store.setName(event.target.value)}
          />
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => store.cancelEditing()}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={store.pending || !editing.name.trim()}>
              Rename
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </DialogBackdrop>
  );
});

const RemovePasskey = observer(function RemovePasskey({
  store,
  google,
}: {
  store: PasskeySettingsStore;
  google: boolean;
}) {
  const { removing } = store;
  if (!removing) return null;
  const last = !google && removing.works && store.working.length === 1;
  return (
    <DialogBackdrop
      role="alertdialog"
      aria-labelledby="remove-passkey-title"
      aria-describedby="remove-passkey-text"
      onClose={() => store.cancelRemoving()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle id="remove-passkey-title">Remove {removing.name}?</DialogTitle>
          <DialogDescription id="remove-passkey-text">
            This signs out every browser that signed in with it, and it can’t sign in again.
            {last && " Nobody can sign in then until you add a device."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            autoFocus
            disabled={store.pending}
            onClick={() => store.cancelRemoving()}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={store.pending}
            onClick={() => void store.remove()}
          >
            Remove
          </Button>
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
});

/** Only in the window of the Mac that runs Cake. No browser and no agent gets these controls. */
export const SettingsPasskeys = observer(function SettingsPasskeys({
  sharing,
  newSignInsStopped,
}: {
  sharing: DesktopSharingSettingsStore;
  newSignInsStopped: boolean;
}) {
  const { passkeys: store } = sharing;
  const { state } = store;
  if (!state) return store.error ? <Callout variant="error">{store.error}</Callout> : null;
  const online = sharing.enabled && !sharing.withoutSignIn;
  const obstacle = !online
    ? "To add a device, enter an internet address above and turn on browser sharing."
    : newSignInsStopped
      ? "To add a device, allow new sign-ins again."
      : undefined;
  return (
    <SettingsSection
      id="setting-passkeys"
      titleId="passkeys-title"
      title="Passkeys"
      help="With a passkey, a device signs in with Face ID, Touch ID or its passcode. Cake keeps nothing that could sign in."
      actions={
        <Button
          variant="outline"
          size="sm"
          disabled={obstacle !== undefined || store.pending}
          onClick={() => void store.add()}
        >
          Add a device
        </Button>
      }
    >
      {state.unreadable && (
        <Callout variant="error">
          Cake can’t read the saved passkeys, so none of them works. Add your devices again.
        </Callout>
      )}
      <SettingsGroup>
        {state.setupExpires !== undefined && !store.adding && (
          <SettingsRow
            label="A code to add a device still works"
            description={
              <>
                Until <ShortTime at={state.setupExpires} />
              </>
            }
            control="fit"
          >
            <Button
              variant="outline"
              size="sm"
              disabled={store.pending}
              onClick={() => void store.cancelCode()}
            >
              Cancel code
            </Button>
          </SettingsRow>
        )}
        {state.passkeys.map(({ id, name, origin, addedAt, lastUsedAt, works }) => (
          <SettingsRow
            key={id}
            label={
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {name}
                {!works && (
                  <Badge size="xs" variant="warning">
                    Doesn’t work
                  </Badge>
                )}
              </span>
            }
            description={
              <span className="grid gap-0.5">
                {!works && <span>Made for {origin}. Add this device again.</span>}
                <MetaList
                  items={[
                    <>
                      Added <ShortTime at={addedAt} />
                    </>,
                    lastUsedAt !== undefined && (
                      <>
                        Last used <ShortTime at={lastUsedAt} />
                      </>
                    ),
                  ]}
                />
              </span>
            }
            control="fit"
          >
            <Button
              variant="outline"
              size="sm"
              aria-label={`Rename ${name}`}
              onClick={() => store.edit(id)}
            >
              Rename
            </Button>
            <Button
              variant="outline"
              size="sm"
              aria-label={`Remove ${name}`}
              onClick={() => store.askToRemove(id)}
            >
              Remove
            </Button>
          </SettingsRow>
        ))}
        {(!state.passkeys.length || obstacle) && (
          <p className="px-3.5 py-2.5 text-xs text-muted-foreground">
            {!state.passkeys.length && "No device has a passkey yet. "}
            {obstacle}
          </p>
        )}
      </SettingsGroup>
      {store.error && <Callout variant="error">{store.error}</Callout>}
      <AddDevice store={store} />
      <RenamePasskey store={store} />
      <RemovePasskey store={store} google={sharing.state?.preferences.google !== undefined} />
    </SettingsSection>
  );
});
