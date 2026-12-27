import type { DesktopSharingPreferences } from "./desktop-sharing-data";

/** A change that lets more people control this computer. Only its owner may confirm one. */
export type SignInRisk =
  | { readonly kind: "no-sign-in"; readonly origin?: string }
  | { readonly kind: "accounts"; readonly emails: ReadonlyArray<string> }
  /** Google signs people in for whoever owns the client, so it must be the owner's own. */
  | { readonly kind: "client" };

/** Whether visitors have to sign in, whichever way. */
export const requiresSignIn = (preferences: DesktopSharingPreferences) =>
  preferences.google !== undefined;

export function signInRisk(
  saved: DesktopSharingPreferences,
  next: DesktopSharingPreferences,
  action: "save" | "enable",
): SignInRisk | undefined {
  if (!requiresSignIn(next))
    return requiresSignIn(saved) || (action === "enable" && next.publicOrigin)
      ? { kind: "no-sign-in", ...(next.publicOrigin ? { origin: next.publicOrigin } : null) }
      : undefined;
  const approved = new Set(saved.google?.allowedEmails.map((email) => email.toLowerCase()));
  const emails =
    next.google?.allowedEmails.filter((email) => !approved.has(email.toLowerCase())) ?? [];
  if (emails.length > 0) return { kind: "accounts", emails };
  return saved.google && next.google && saved.google.clientId !== next.google.clientId
    ? { kind: "client" }
    : undefined;
}

export const ownerMustConfirm =
  "Only the owner can turn off sign-in, share an HTTPS address without it, approve accounts or change the Google client. Ask them to do it in Settings → Network & privacy → Remote access. Nothing was changed.";
