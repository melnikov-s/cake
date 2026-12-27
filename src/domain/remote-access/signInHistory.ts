import type { RemoteSession } from "../../contracts/desktop/desktop-sharing-data";
import type {
  SignedInBrowsers,
  SignInEndReason,
  SignInRecord,
  SignInRefusal,
} from "../../contracts/desktop/signed-in-browsers";

/** What Cake keeps about sign-ins. Who is signed in now lives only in memory. */
export interface SignInHistory {
  readonly newSignInsStopped: boolean;
  /** Newest first. */
  readonly records: ReadonlyArray<SignInRecord>;
  /** Ended sign-ins, until they would have expired. After an update that failed, the previous Cake
   * gets the sign-ins from before it, and must not bring these back. */
  readonly signedOut: ReadonlyArray<{ readonly id: string; readonly expires: number }>;
}

interface SignIn {
  readonly id: string;
  readonly account: string;
  readonly passkey?: true;
  readonly device: string;
}

export type SignInEvent =
  | (SignIn & { readonly type: "signed-in"; readonly at: number })
  | (SignIn & { readonly type: "refused"; readonly at: number; readonly reason: SignInRefusal })
  | {
      readonly type: "ended";
      readonly id: string;
      readonly at: number;
      readonly expires: number;
      readonly reason: SignInEndReason;
    };

export interface LiveSignIn extends SignIn {
  readonly signedInAt: number;
  readonly lastActiveAt: number;
  readonly connected: boolean;
}

/** Each kind has its own limit, so refused strangers can't push out who was signed in. */
const LIMITS = { SignedIn: 30, Refused: 20 } as const;

const bounded = (records: ReadonlyArray<SignInRecord>) => {
  const kept = { SignedIn: 0, Refused: 0 };
  return records.filter(({ _tag }) => ++kept[_tag] <= LIMITS[_tag]);
};

export function recordSignInEvent(history: SignInHistory, event: SignInEvent): SignInHistory {
  const { records } = history;
  if (event.type === "ended")
    return {
      ...history,
      records: records.map((record) =>
        record._tag === "SignedIn" && record.id === event.id
          ? { ...record, ended: { at: event.at, reason: event.reason } }
          : record,
      ),
      signedOut: [
        ...history.signedOut.filter(({ expires }) => expires > event.at),
        { id: event.id, expires: event.expires },
      ],
    };
  const { id, account, passkey, device, at } = event;
  const signIn = { id, account, ...(passkey ? { passkey } : null), device, at };
  if (event.type === "signed-in")
    return {
      ...history,
      records: bounded([{ _tag: "SignedIn", ...signIn }, ...records]),
    };
  const { reason } = event;
  const earlier = records.find(
    (record) =>
      record._tag === "Refused" &&
      record.account === account &&
      record.passkey === passkey &&
      record.reason === reason,
  );
  const attempts = earlier?._tag === "Refused" ? earlier.attempts + 1 : 1;
  return {
    ...history,
    records: bounded([
      { _tag: "Refused", ...signIn, reason, attempts },
      ...records.filter((record) => record !== earlier),
    ]),
  };
}

/** The handed-over sign-ins that nobody ended since. */
export const withoutSignedOut = (
  { signedOut }: SignInHistory,
  sessions: ReadonlyArray<RemoteSession>,
) => sessions.filter(({ details }) => !signedOut.some(({ id }) => id === details?.id));

export function describeSignedInBrowsers(
  { records, newSignInsStopped }: SignInHistory,
  live: ReadonlyArray<LiveSignIn>,
  viewerId: string | undefined,
): SignedInBrowsers {
  const signedIn = new Set(live.map(({ id }) => id));
  return {
    browsers: live
      .map((signIn) => ({ ...signIn, current: signIn.id === viewerId }))
      .sort((a, b) => b.signedInAt - a.signedInAt),
    history: records.map((record) =>
      record._tag === "SignedIn" && !record.ended && !signedIn.has(record.id)
        ? { ...record, ended: { reason: "cake-quit" } }
        : record,
    ),
    newSignInsStopped,
  };
}
