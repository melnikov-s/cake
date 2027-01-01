import { createHmac } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { signInAddress, signInReturn } from "../../contracts/application/page-address";
import type { RemoteSession } from "../../contracts/desktop/desktop-sharing-data";
import { makeBrowserSessions, type SignInAccount, type SignInReports } from "./BrowserSessions";
import { googleCallbackPath, makeGoogleSignIn, type GoogleSignInOptions } from "./GoogleSignIn";
import type { PasskeyRegistry } from "./PasskeyRegistry";
import { makePasskeySignIn } from "./PasskeySignIn";
import { signInPage } from "./signInPages";

export interface RemoteAccessOptions {
  /** The HTTPS address that everybody comes in through. */
  readonly origin: string;
  readonly passkeys: PasskeyRegistry;
  readonly google?: GoogleSignInOptions & { readonly allowedEmails: ReadonlyArray<string> };
  readonly signIns: SignInReports;
  /** Signed in before Cake restarted itself. */
  readonly sessions?: ReadonlyArray<RemoteSession>;
  readonly now?: () => number;
}

/** Listener-owned authentication boundary of the HTTPS address. With no passkey and without Google
 * it admits nobody, except the device that brings a valid setup code. */
export function makeRemoteAccess(options: RemoteAccessOptions) {
  const { origin, passkeys: registry, signIns } = options;
  const now = options.now ?? Date.now;
  const approve = (emails: ReadonlyArray<string>) =>
    new Set(emails.map((email) => email.toLowerCase()));
  let approved = approve(options.google?.allowedEmails ?? []);
  let closed = false;

  const sessions = makeBrowserSessions({
    allowed: (account) =>
      !closed &&
      (account.type === "google" ? approved.has(account.email) : registry.has(account.id, origin)),
    describe: (account) =>
      account.type === "google"
        ? { account: account.email }
        : { account: registry.name(account.id) ?? "Removed", passkey: true },
    // Every passkey is the owner's.
    pageAccount: (account: SignInAccount) =>
      account.type === "google"
        ? createHmac("sha256", options.google?.clientId ?? "")
            .update(account.email)
            .digest("base64url")
        : "passkey",
    signIns,
    ...(options.sessions ? { resumed: options.sessions } : null),
    now,
  });
  const google = options.google && makeGoogleSignIn({ ...options.google, origin, sessions, now });
  const passkeys = makePasskeySignIn({ origin, registry, sessions, now });

  const redirect = (response: ServerResponse, location: string) => {
    response.writeHead(303, { Location: location });
    response.end();
  };
  const deny = (response: ServerResponse, status: number) => {
    response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Sign-in required");
  };
  const securityHeaders = (response: ServerResponse) => {
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  };
  const isGoogleCallback = (request: IncomingMessage) =>
    google !== undefined && request.method === "POST" && request.url === googleCallbackPath;

  return {
    /** The one request that Google's site sends. It needs no Origin of Cake's own. */
    isGoogleCallback,
    rejectGoogleCallback(response: ServerResponse) {
      securityHeaders(response);
      google?.rejectCallback(response);
    },
    /** Invoked after exact Host/Origin validation, before ANY application route. */
    async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
      securityHeaders(response);
      const url = request.url ?? "";
      const returnTo = request.method === "GET" ? signInReturn(url) : undefined;
      if (returnTo !== undefined) {
        const publicKey = await passkeys.begin(request, response);
        const button = google?.begin(response, returnTo);
        const { html, contentSecurityPolicy } = signInPage({
          publicKey,
          returnTo,
          ...(button ? { google: button } : null),
        });
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.setHeader("Content-Security-Policy", contentSecurityPolicy);
        response.end(html);
        return true;
      }
      if (google && isGoogleCallback(request)) {
        await google.handleCallback(request, response);
        return true;
      }
      if (await passkeys.handleHttp(request, response)) return true;
      if (url === "/auth/logout" && request.method === "POST") {
        if (request.headers.origin !== origin) deny(response, 403);
        else {
          sessions.leave(request, response);
          redirect(response, "/auth/login");
        }
        return true;
      }
      if (!sessions.signedIn(request)) {
        if (
          request.method === "GET" &&
          (url === "/" || request.headers.accept?.includes("text/html"))
        )
          redirect(response, signInAddress(url || "/"));
        else deny(response, 401);
        return true;
      }
      if (url === "/auth/session" && request.method === "GET") {
        response.writeHead(204);
        response.end();
        return true;
      }
      return false;
    },
    authorizeUpgrade: sessions.authorizeUpgrade,
    signedIn: sessions.signedIn,
    activeOn: sessions.activeOn,
    signOut: sessions.signOut,
    browsers: sessions.browsers,
    sessions: sessions.handoff,
    /** Signs out the browsers of a passkey that was just removed. */
    passkeyRemoved: sessions.endDisallowed,
    setAllowedEmails(emails: ReadonlyArray<string>) {
      approved = approve(options.google ? emails : []);
      sessions.endDisallowed();
    },
    close() {
      closed = true;
      sessions.close();
    },
  };
}
export type RemoteAccess = ReturnType<typeof makeRemoteAccess>;
