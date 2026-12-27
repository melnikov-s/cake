import { Schema } from "effect";

/** `account` is what the owner knows the person by: for Google, the email address, and with
 * `passkey`, the name of the passkey. `id` names a sign-in for the owner. It is neither the session
 * cookie nor derived from it, so it can't be used to sign in. `device` comes from the User-Agent,
 * which a client can fake. */
const signIn = {
  id: Schema.String,
  account: Schema.String,
  passkey: Schema.optionalKey(Schema.Literal(true)),
  device: Schema.String,
};

const SignedInBrowser = Schema.Struct({
  ...signIn,
  signedInAt: Schema.Number,
  lastActiveAt: Schema.Number,
  connected: Schema.Boolean,
  /** The browser that reads this list. Never true for the desktop app. */
  current: Schema.Boolean,
});

const SignInEndReason = Schema.Literals([
  "signed-out",
  "signed-in-again",
  "expired",
  /** The account or the passkey. */
  "account-removed",
  "sign-in-limit",
  "sharing-off",
  /** Nothing recorded an end, and the sign-in is gone: Cake quit or crashed. */
  "cake-quit",
]);
export type SignInEndReason = typeof SignInEndReason.Type;

const SignInRefusal = Schema.Literals(["not-approved", "stopped", "not-confirmed"]);
export type SignInRefusal = typeof SignInRefusal.Type;

export const SignInRecord = Schema.TaggedUnion({
  SignedIn: {
    ...signIn,
    at: Schema.Number,
    ended: Schema.optionalKey(
      Schema.Struct({ at: Schema.optionalKey(Schema.Number), reason: SignInEndReason }),
    ),
  },
  /** One per account and reason, for its latest attempt. */
  Refused: { ...signIn, at: Schema.Number, reason: SignInRefusal, attempts: Schema.Int },
});
export type SignInRecord = typeof SignInRecord.Type;

export const SignedInBrowsers = Schema.Struct({
  browsers: Schema.Array(SignedInBrowser),
  /** Newest first. */
  history: Schema.Array(SignInRecord),
  newSignInsStopped: Schema.Boolean,
});
export interface SignedInBrowsers extends Schema.Schema.Type<typeof SignedInBrowsers> {}

export const SignOutInput = Schema.Struct({
  /** Every browser when absent. */
  browserId: Schema.optionalKey(Schema.String),
  /** Until the owner allows them again in the desktop app. */
  stopNewSignIns: Schema.Boolean,
});
export interface SignOutInput extends Schema.Schema.Type<typeof SignOutInput> {}
