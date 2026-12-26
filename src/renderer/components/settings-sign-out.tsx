import { observer } from "r-state-tree/react";
import type { SignOutStore } from "../stores/SignOutStore";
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

export const SettingsSignOut = observer(function SettingsSignOut({
  store,
}: {
  store: SignOutStore;
}) {
  return (
    <>
      {store.error && <Callout variant="error">{store.error}</Callout>}
      <div>
        <Button
          variant="outline"
          size="sm"
          disabled={store.pending}
          onClick={() => void store.request()}
        >
          Sign out of Cake
        </Button>
      </div>
      {store.unsent > 0 && (
        <DialogBackdrop onClose={() => store.cancel()}>
          <DialogContent role="alertdialog" aria-labelledby="sign-out-title">
            <DialogHeader>
              <DialogTitle id="sign-out-title">
                {store.unsent === 1
                  ? "Delete 1 unsent message?"
                  : `Delete ${store.unsent} unsent messages?`}
              </DialogTitle>
              <DialogDescription>
                Signing out deletes messages that Cake hasn't received yet.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" disabled={store.pending} onClick={() => store.cancel()}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                disabled={store.pending}
                onClick={() => void store.confirm()}
              >
                Delete and sign out
              </Button>
            </DialogFooter>
          </DialogContent>
        </DialogBackdrop>
      )}
    </>
  );
});
