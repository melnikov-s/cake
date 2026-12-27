import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { OAuth2Client } from "google-auth-library";
import { Option, Schema } from "effect";
import { signInAddress, signInReturn } from "../../contracts/application/page-address";
import type { RemoteSession } from "../../contracts/desktop/desktop-sharing-data";
import { failurePage, loginPage, type SignInFailure } from "./signInPages";

const loginCookie = "__Host-cake-login";
const sessionCookie = "__Host-cake-session";
/** Names the signed-in account for the page, which must not send another account's messages. */
const accountCookie = "__Host-cake-account";
const sessionLifetime = 7 * 24 * 60 * 60 * 1000;
const flowLifetime = 10 * 60 * 1000;
const token = () => randomBytes(32).toString("base64url");
/** Sessions are kept by this hash, so what leaves the process can't be used to sign in. */
const sessionKey = (id: string) => createHash("sha256").update(id).digest("base64url");
const Identity = Schema.Struct({
  sub: Schema.NonEmptyString.check(Schema.isMaxLength(255)),
  email: Schema.NonEmptyString.check(Schema.isMaxLength(254)),
  email_verified: Schema.Literal(true),
  nonce: Schema.NonEmptyString,
});

export interface GoogleAccountBinding {
  readonly email: string;
  readonly subject: string;
}

const GoogleIdentityClaims = Schema.Struct({
  sub: Schema.String,
  email: Schema.optionalKey(Schema.String),
  email_verified: Schema.optionalKey(Schema.Boolean),
  nonce: Schema.optionalKey(Schema.String),
});
export interface GoogleIdentityClaims extends Schema.Schema.Type<typeof GoogleIdentityClaims> {}

export interface GoogleRemoteAccessOptions {
  readonly clientId: string;
  readonly origin: string;
  readonly allowedEmails: ReadonlyArray<string>;
  /** Durable, serialized binding. Must reject removed accounts and conflicting subjects. */
  readonly bindAccount: (account: GoogleAccountBinding) => Promise<void>;
  /** Signed in before Cake restarted itself. */
  readonly sessions?: ReadonlyArray<RemoteSession>;
  readonly verifyIdentity?: (credential: string) => Promise<GoogleIdentityClaims | undefined>;
  readonly now?: () => number;
}

const cookie = (request: IncomingMessage, name: string) => {
  const matches = (request.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`));
  return matches.length === 1 ? matches[0]?.slice(name.length + 1) : undefined;
};
const equal = (a: string | undefined, b: string | undefined) =>
  !!a &&
  !!b &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
const setCookie = (name: string, value: string, seconds: number, sameSite: "Lax" | "None") =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=${seconds}`;
/** Readable by the page, and never evidence of who the request comes from. */
const setAccountCookie = (value: string, seconds: number) =>
  `${accountCookie}=${value}; Path=/; Secure; SameSite=Lax; Max-Age=${seconds}`;
const securityHeaders = (response: ServerResponse) => {
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
};
const refuseSignIn = (response: ServerResponse, failure: SignInFailure, status = 403) => {
  const { html, contentSecurityPolicy } = failurePage(failure);
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": contentSecurityPolicy,
  });
  response.end(html);
};

/** Listener-owned authentication boundary. Registries are authoritative ephemeral login/session
 * state, not caches. Quit/disable revokes all sessions; only a restart that updates Cake passes them
 * on. Socket lifetime follows its session.
 * Google receives only an OIDC sign-in request; Cake never requests API or refresh tokens.
 */
export function makeGoogleRemoteAccess(options: GoogleRemoteAccessOptions) {
  const now = options.now ?? Date.now;
  let allowed = new Set(options.allowedEmails.map((email) => email.toLowerCase()));
  const flows = new Map<string, { readonly expires: number; readonly returnTo: string }>();
  const sessions = new Map<
    string,
    {
      email: string;
      expires: number;
      sockets: Set<Socket>;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const client = new OAuth2Client(options.clientId);
  const verifyIdentity =
    options.verifyIdentity ??
    (async (credential: string) => {
      const ticket = await client.verifyIdToken({
        idToken: credential,
        audience: options.clientId,
      });
      return Option.getOrUndefined(
        Schema.decodeUnknownOption(GoogleIdentityClaims)(ticket.getPayload()),
      );
    });
  const revoke = (key: string) => {
    const session = sessions.get(key);
    if (!session) return;
    sessions.delete(key);
    clearTimeout(session.timer);
    for (const socket of session.sockets) socket.destroy();
  };
  const admit = ({ key, email, expires }: RemoteSession) => {
    const timer = setTimeout(() => revoke(key), expires - now());
    timer.unref();
    sessions.set(key, { email, expires, sockets: new Set(), timer });
  };
  for (const session of options.sessions ?? []) if (session.expires > now()) admit(session);
  const keyOf = (request: IncomingMessage) => {
    const id = cookie(request, sessionCookie);
    return id && sessionKey(id);
  };
  const sessionFor = (request: IncomingMessage) => {
    const key = keyOf(request);
    const session = key && sessions.get(key);
    if (!session) return undefined;
    if (session.expires <= now() || !allowed.has(session.email)) {
      revoke(key);
      return undefined;
    }
    return session;
  };
  const redirect = (response: ServerResponse, location: string) => {
    response.writeHead(303, { Location: location });
    response.end();
  };
  const deny = (response: ServerResponse, status = 403) => {
    response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Sign-in required");
  };

  return {
    /** Answers a callback that failed Origin validation, without reading it or the sign-in state. */
    rejectCallback(response: ServerResponse) {
      securityHeaders(response);
      refuseSignIn(response, "rejected");
    },
    /** Invoked after exact Host/Origin validation, before ANY application route. */
    async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
      securityHeaders(response);
      const returnTo = request.method === "GET" && signInReturn(request.url ?? "");
      if (returnTo) {
        for (const [id, { expires }] of flows) if (expires <= now()) flows.delete(id);
        // Abandoned anonymous flows must not lock everyone else out of sign-in.
        const oldest = flows.keys().next();
        if (flows.size >= 256 && !oldest.done) flows.delete(oldest.value);
        const nonce = token();
        flows.set(nonce, { expires: now() + flowLifetime, returnTo });
        response.setHeader(
          "Set-Cookie",
          setCookie(loginCookie, nonce, flowLifetime / 1000, "None"),
        );
        const { html, contentSecurityPolicy } = loginPage({
          clientId: options.clientId,
          origin: options.origin,
          nonce,
          styleNonce: token(),
        });
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.setHeader("Content-Security-Policy", contentSecurityPolicy);
        response.end(html);
        return true;
      }
      if (request.url === "/auth/google/callback" && request.method === "POST") {
        const nonce = cookie(request, loginCookie);
        const flow = nonce ? flows.get(nonce) : undefined;
        // Single-use browser-bound nonce plus Google's required double-submit CSRF check.
        if (nonce) flows.delete(nonce);
        response.setHeader("Set-Cookie", setCookie(loginCookie, "", 0, "None"));
        if (!nonce || !flow || flow.expires <= now()) {
          refuseSignIn(response, "expired");
          return true;
        }
        if (
          request.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded"
        ) {
          refuseSignIn(response, "rejected");
          return true;
        }
        try {
          let size = 0;
          const chunks: Buffer[] = [];
          for await (const chunk of request) {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.byteLength;
            if (size > 16384) {
              refuseSignIn(response, "rejected", 413);
              return true;
            }
            chunks.push(bytes);
          }
          const body = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
          if (
            body.getAll("g_csrf_token").length !== 1 ||
            body.getAll("credential").length !== 1 ||
            !equal(cookie(request, "g_csrf_token"), body.get("g_csrf_token") ?? undefined)
          ) {
            refuseSignIn(response, "rejected");
            return true;
          }
          const identity = Schema.decodeUnknownOption(Identity)(
            await verifyIdentity(body.get("credential") ?? ""),
          );
          if (Option.isNone(identity) || !equal(identity.value.nonce, nonce)) {
            refuseSignIn(response, "rejected");
            return true;
          }
          const email = identity.value.email.toLowerCase();
          if (!allowed.has(email)) {
            refuseSignIn(response, "account");
            return true;
          }
          await options.bindAccount({ email, subject: identity.value.sub });
          // Authorization may have changed while Google verification/durable binding was pending.
          if (!allowed.has(email) || response.destroyed) {
            refuseSignIn(response, "account");
            return true;
          }
          const previous = keyOf(request);
          if (previous) revoke(previous);
          // Bound personal-host memory use; signing in again rotates old sessions at the cap.
          if (sessions.size >= 128) {
            const oldest = sessions.keys().next().value;
            if (oldest) revoke(oldest);
          }
          const id = token();
          admit({ key: sessionKey(id), email, expires: now() + sessionLifetime });
          response.setHeader("Set-Cookie", [
            setCookie(loginCookie, "", 0, "None"),
            setCookie(sessionCookie, id, sessionLifetime / 1000, "Lax"),
            // The same after a restart, but not the address itself.
            setAccountCookie(
              createHmac("sha256", options.clientId).update(email).digest("base64url"),
              sessionLifetime / 1000,
            ),
          ]);
          redirect(response, flow.returnTo);
        } catch {
          // Never return Google's token, account details, or verifier error to public clients.
          refuseSignIn(response, "rejected");
        }
        return true;
      }
      if (request.url === "/auth/logout" && request.method === "POST") {
        if (request.headers.origin !== options.origin) {
          deny(response);
          return true;
        }
        const key = keyOf(request);
        if (key) revoke(key);
        response.setHeader("Set-Cookie", [
          setCookie(sessionCookie, "", 0, "Lax"),
          setAccountCookie("", 0),
        ]);
        redirect(response, "/auth/login");
        return true;
      }
      if (!sessionFor(request)) {
        if (
          request.method === "GET" &&
          (request.url === "/" || request.headers.accept?.includes("text/html"))
        )
          redirect(response, signInAddress(request.url ?? "/"));
        else deny(response, 401);
        return true;
      }
      if (request.url === "/auth/session" && request.method === "GET") {
        response.writeHead(204);
        response.end();
        return true;
      }
      return false;
    },
    authorizeUpgrade(request: IncomingMessage) {
      const session = sessionFor(request);
      if (!session) return false;
      session.sockets.add(request.socket);
      request.socket.once("close", () => session.sockets.delete(request.socket));
      return true;
    },
    sessions: (): ReadonlyArray<RemoteSession> =>
      Array.from(sessions, ([key, { email, expires }]) => ({ key, email, expires })),
    setAllowedEmails(emails: ReadonlyArray<string>) {
      allowed = new Set(emails.map((email) => email.toLowerCase()));
      for (const [id, session] of sessions) if (!allowed.has(session.email)) revoke(id);
    },
    close() {
      allowed.clear();
      flows.clear();
      for (const id of sessions.keys()) revoke(id);
    },
  };
}
export type GoogleRemoteAccess = ReturnType<typeof makeGoogleRemoteAccess>;
