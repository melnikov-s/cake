import { observer } from "r-state-tree/react";
import type { SignInRecord } from "../../contracts/desktop/signed-in-browsers";
import type { SignedInBrowsersStore } from "../stores/SignedInBrowsersStore";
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
import { DisclosureTrigger } from "./ui/disclosure-trigger";
import { Input } from "./ui/input";
import { MetaList } from "./ui/meta-list";
import { ShortTime } from "./ui/short-time";
import { StatusDot } from "./ui/status-dot";

const ends = {
  "signed-out": "Signed out",
  "signed-in-again": "Signed in again",
  expired: "Expired",
  "account-removed": "Account removed",
  "sign-in-limit": "Replaced by a newer sign-in",
  "sharing-off": "Sharing turned off",
  "cake-quit": "Ended when Cake quit",
} as const;
const refusals = {
  "not-approved": "Refused: account not approved",
  stopped: "Refused: new sign-ins stopped",
  "not-confirmed": "Refused: account not confirmed",
} as const;

/** Both kinds can have the same text, such as "iPhone". */
const signInName = ({ account, passkey }: { account: string; passkey?: true }) =>
  passkey ? `Passkey “${account}”` : account;

function HistoryRow({ record }: { record: SignInRecord }) {
  const facts =
    record._tag === "Refused"
      ? [
          <span className="text-destructive">{refusals[record.reason]}</span>,
          <ShortTime at={record.at} />,
          record.attempts > 1 && `${record.attempts} attempts`,
        ]
      : [
          <>
            Signed in <ShortTime at={record.at} />
          </>,
          record.ended && (
            <>
              {record.passkey && record.ended.reason === "account-removed"
                ? "Passkey removed"
                : ends[record.ended.reason]}{" "}
              {record.ended.at !== undefined && <ShortTime at={record.ended.at} />}
            </>
          ),
        ];
  return (
    <li className="grid gap-0.5 py-2 text-xs">
      <MetaList
        className="[overflow-wrap:anywhere]"
        items={[<span className="text-foreground">{signInName(record)}</span>, record.device]}
      />
      <MetaList items={facts} />
    </li>
  );
}

const SignOutQuestion = observer(function SignOutQuestion({
  store,
  onHost,
}: {
  store: SignedInBrowsersStore;
  onHost: boolean;
}) {
  const [first] = store.leaving;
  if (!first) return null;
  const stopped = store.state?.newSignInsStopped === true;
  const includesThis = store.leaving.some(({ current }) => current);
  const staysOut = stopped || store.stopNewSignIns;
  return (
    <DialogBackdrop
      role="alertdialog"
      aria-labelledby="sign-out-browser-title"
      aria-describedby="sign-out-browser-description"
      onClose={() => store.cancel()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle id="sign-out-browser-title">
            {store.leavingAll ? "Sign out all browsers?" : `Sign out ${first.device}?`}
          </DialogTitle>
          <DialogDescription id="sign-out-browser-description">
            {includesThis && "This includes the browser you are using. "}
            {staysOut
              ? `Nobody can sign in again until you allow it ${onHost ? "here" : "at the Mac"}.`
              : store.leavingAll
                ? "Passkeys and approved accounts can sign in again."
                : first.passkey
                  ? `It can sign in again with its passkey. To keep it out, remove the passkey${onHost ? "" : " at the Mac"}.`
                  : "An approved account can sign in again."}
          </DialogDescription>
        </DialogHeader>
        {!stopped && (
          <label className="mt-4 flex items-center gap-2 text-sm phone:min-h-11">
            <Input
              type="checkbox"
              checked={store.stopNewSignIns}
              disabled={store.pending}
              onChange={(event) => store.setStopNewSignIns(event.currentTarget.checked)}
            />
            Also stop new sign-ins
          </label>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            disabled={store.pending}
            onClick={() => store.cancel()}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={store.pending}
            onClick={() => void store.signOut()}
          >
            {store.leavingAll ? "Sign out all" : "Sign out"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </DialogBackdrop>
  );
});

export const SettingsSignedInBrowsers = observer(function SettingsSignedInBrowsers({
  store,
  onHost,
  required,
}: {
  store: SignedInBrowsersStore;
  /** This computer runs Cake, so new sign-ins can be allowed again here. */
  onHost: boolean;
  /** People sign in. Without that, only what happened before is worth showing. */
  required: boolean;
}) {
  const { state, error } = store;
  if (!state) return error ? <Callout variant="error">{error}</Callout> : null;
  const { browsers, history, newSignInsStopped } = state;
  if (!required && !browsers.length && !history.length && !newSignInsStopped) return null;
  const refused = history.filter(({ _tag }) => _tag === "Refused").length;
  return (
    <SettingsSection
      id="setting-signed-in-browsers"
      titleId="signed-in-browsers-title"
      title="Signed-in browsers"
      help="Each browser reports its own device name, so a name proves nothing."
      actions={
        browsers.length > (onHost ? 1 : 0) && (
          <Button variant="outline" size="sm" onClick={() => store.ask()}>
            Sign out all
          </Button>
        )
      }
    >
      <SettingsGroup>
        {newSignInsStopped && (
          <SettingsRow
            label="New sign-ins are stopped"
            description={onHost ? undefined : "Allow them again at the Mac."}
            control="fit"
          >
            {onHost && (
              <Button
                variant="outline"
                size="sm"
                disabled={store.pending}
                onClick={() => void store.allowNewSignIns()}
              >
                Allow again
              </Button>
            )}
          </SettingsRow>
        )}
        {browsers.map((browser) => {
          const { id, device, signedInAt, lastActiveAt, connected, current } = browser;
          return (
            <SettingsRow
              key={id}
              label={
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {device}
                  {current && <Badge size="xs">This browser</Badge>}
                </span>
              }
              description={
                <span className="grid gap-0.5">
                  <span>{signInName(browser)}</span>
                  <MetaList
                    items={[
                      <>
                        <StatusDot
                          size="sm"
                          status={connected ? "ready" : "stopped"}
                          className="mr-1.5 align-middle"
                        />
                        {connected ? "Connected" : "Not connected"}
                      </>,
                      <>
                        Last active <ShortTime at={lastActiveAt} />
                      </>,
                      <>
                        Signed in <ShortTime at={signedInAt} />
                      </>,
                    ]}
                  />
                </span>
              }
              control="fit"
            >
              {/* "Sign out of Cake" does that here, and asks about unsent messages. */}
              {!current && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Sign out ${device}`}
                  onClick={() => store.ask(id)}
                >
                  Sign out
                </Button>
              )}
            </SettingsRow>
          );
        })}
        {!browsers.length && (
          <p className="px-3.5 py-2.5 text-xs text-muted-foreground">No browser is signed in.</p>
        )}
        {history.length > 0 && (
          <div className="px-3.5 py-2.5">
            <DisclosureTrigger
              title="Recent sign-ins"
              subtitle={refused > 0 ? `${refused} refused` : undefined}
              open={store.historyOpen}
              onClick={() => store.toggleHistory()}
            />
            {store.historyOpen && (
              <ul className="mt-1 divide-y divide-border/60 text-muted-foreground">
                {history.map((record) => (
                  <HistoryRow key={record.id} record={record} />
                ))}
              </ul>
            )}
          </div>
        )}
      </SettingsGroup>
      {error && <Callout variant="error">{error}</Callout>}
      <SignOutQuestion store={store} onHost={onHost} />
    </SettingsSection>
  );
});
