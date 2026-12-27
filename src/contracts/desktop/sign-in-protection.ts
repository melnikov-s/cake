import type { DesktopSharingPreferences } from "./desktop-sharing-data";

/** A change to who can control this computer. Only its owner may confirm one. */
export type SignInRisk =
  /** Without the HTTPS address, Cake is shared on the local network, where nobody signs in. */
  | { readonly kind: "no-sign-in" }
  /** Passkeys belong to the address they were made for. */
  | { readonly kind: "address"; readonly from: string }
  | { readonly kind: "google-off" }
  | { readonly kind: "accounts"; readonly emails: ReadonlyArray<string> }
  /** Google signs people in for whoever owns the client, so it must be the owner's own. */
  | { readonly kind: "client" };

/** The HTTPS address can be reached from the internet, so nobody gets in there without signing in.
 * There is no exception: while neither Google nor a passkey is set up, it admits nobody. */
export const requiresSignIn = (preferences: DesktopSharingPreferences) =>
  preferences.publicOrigin !== undefined;

/** Everything that the owner has to confirm about a change, all at once. */
export function signInRisks(
  saved: DesktopSharingPreferences,
  next: DesktopSharingPreferences,
  /** Whether a passkey works at the saved address. */
  hasPasskeys: boolean,
): ReadonlyArray<SignInRisk> {
  const risks: SignInRisk[] = [];
  if (requiresSignIn(saved) && !requiresSignIn(next)) risks.push({ kind: "no-sign-in" });
  else {
    if (hasPasskeys && saved.publicOrigin && saved.publicOrigin !== next.publicOrigin)
      risks.push({ kind: "address", from: saved.publicOrigin });
    if (saved.google && !next.google) risks.push({ kind: "google-off" });
  }
  const approved = new Set(saved.google?.allowedEmails.map((email) => email.toLowerCase()));
  const emails =
    next.google?.allowedEmails.filter((email) => !approved.has(email.toLowerCase())) ?? [];
  if (emails.length > 0) risks.push({ kind: "accounts", emails });
  if (saved.google && next.google && saved.google.clientId !== next.google.clientId)
    risks.push({ kind: "client" });
  return risks;
}

export const ownerMustConfirm =
  "Only the owner can turn off sign-in, change an address that passkeys belong to, turn off Google sign-in, approve accounts or change the Google client. Ask them to do it in Settings → Network & privacy → Remote access. Nothing was changed.";
