import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { OAuth2Client } from "google-auth-library";
import { Option, Schema } from "effect";
import { canonicalPageAddress } from "../../contracts/application/page-address";
import type { SignInRefusal } from "../../contracts/desktop/signed-in-browsers";
import type { BrowserSessions } from "./BrowserSessions";
import { makeSignInChallenges } from "./signInChallenges";
import { httpOnlyCookie, readCookie } from "./signInCookies";
import { failurePage, type GoogleButton, type SignInFailure } from "./signInPages";

export const googleCallbackPath = "/auth/google/callback";
/** Google's nonce, and the page to come back to. */
const loginCookie = "__Host-cake-login";
const FLOW_LIFETIME = 10 * 60 * 1000;
const MAX_BODY = 16_384;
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

export interface GoogleSignInOptions {
  readonly clientId: string;
  /** Durable, serialized binding. Must reject removed accounts and conflicting subjects. */
  readonly bindAccount: (account: GoogleAccountBinding) => Promise<void>;
  readonly verifyIdentity?: (credential: string) => Promise<GoogleIdentityClaims | undefined>;
}

const equal = (a: string | undefined, b: string | undefined) =>
  !!a &&
  !!b &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
const refuse = (response: ServerResponse, failure: SignInFailure, status = 403) => {
  const { html, contentSecurityPolicy } = failurePage(failure);
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": contentSecurityPolicy,
  });
  response.end(html);
};
const failures = {
  "not-approved": "account",
  stopped: "stopped",
  "not-confirmed": "rejected",
} as const satisfies Record<SignInRefusal, SignInFailure>;

/** Google receives only an OIDC sign-in request; Cake never requests API or refresh tokens. Nothing
 * is kept for a visitor until Google has vouched for them. */
export function makeGoogleSignIn(
  options: GoogleSignInOptions & {
    readonly origin: string;
    readonly sessions: BrowserSessions;
    readonly now: () => number;
  },
) {
  const { clientId, origin, sessions, now } = options;
  const challenges = makeSignInChallenges({ lifetime: FLOW_LIFETIME, now });
  const client = new OAuth2Client(clientId);
  const verifyIdentity =
    options.verifyIdentity ??
    (async (credential: string) => {
      const ticket = await client.verifyIdToken({ idToken: credential, audience: clientId });
      return Option.getOrUndefined(
        Schema.decodeUnknownOption(GoogleIdentityClaims)(ticket.getPayload()),
      );
    });

  /** The browser is known by the nonce itself, which only its cookie and Google's token have. */
  const flowOf = (request: IncomingMessage) => {
    const [nonce = "", page = ""] = (readCookie(request, loginCookie) ?? "").split(".");
    if (challenges.check(nonce, "google", "") !== "valid") return undefined;
    const returnTo = canonicalPageAddress(Buffer.from(page, "base64url").toString("utf8")) ?? "/";
    return { nonce, returnTo };
  };
  const readForm = async (request: IncomingMessage) => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.byteLength;
      if (size > MAX_BODY) return undefined;
      chunks.push(bytes);
    }
    return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
  };

  return {
    /** What the sign-in page needs for Google's button. */
    begin(response: ServerResponse, returnTo: string): GoogleButton {
      const nonce = challenges.issue("google", "").toString("base64url");
      const page = Buffer.from(returnTo).toString("base64url");
      // Google posts the answer from its own site, which only this SameSite allows.
      response.appendHeader(
        "Set-Cookie",
        httpOnlyCookie(loginCookie, `${nonce}.${page}`, FLOW_LIFETIME / 1000, "None"),
      );
      return { clientId, origin, nonce, styleNonce: randomBytes(32).toString("base64url") };
    },
    /** Answers a callback that failed Origin validation, without reading it or the sign-in state. */
    rejectCallback: (response: ServerResponse) => refuse(response, "rejected"),
    async handleCallback(request: IncomingMessage, response: ServerResponse): Promise<void> {
      const flow = flowOf(request);
      response.appendHeader("Set-Cookie", httpOnlyCookie(loginCookie, "", 0, "None"));
      if (!flow) return refuse(response, "expired");
      if (request.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded")
        return refuse(response, "rejected");
      try {
        const body = await readForm(request);
        if (!body) return refuse(response, "rejected", 413);
        // Google's required double-submit CSRF check.
        if (
          body.getAll("g_csrf_token").length !== 1 ||
          body.getAll("credential").length !== 1 ||
          !equal(readCookie(request, "g_csrf_token"), body.get("g_csrf_token") ?? undefined)
        )
          return refuse(response, "rejected");
        const identity = Schema.decodeUnknownOption(Identity)(
          await verifyIdentity(body.get("credential") ?? ""),
        );
        if (Option.isNone(identity) || !equal(identity.value.nonce, flow.nonce))
          return refuse(response, "rejected");
        if (!challenges.use(flow.nonce)) return refuse(response, "expired");
        const email = identity.value.email.toLowerCase();
        const account = { type: "google", email } as const;
        // Only from here on: Google vouches for this account, so nobody can invent entries.
        const turnAway = (reason: SignInRefusal) => {
          sessions.recordRefusal(request, account, reason);
          refuse(response, failures[reason]);
        };
        const refused = sessions.refusal(account);
        if (refused) return turnAway(refused);
        try {
          await options.bindAccount({ email, subject: identity.value.sub });
        } catch {
          return turnAway(sessions.refusal(account) ?? "not-confirmed");
        }
        // Authorization may have changed while the durable binding was pending.
        const refusedNow = sessions.refusal(account);
        if (refusedNow) return turnAway(refusedNow);
        if (response.destroyed) return;
        sessions.admit(request, response, account);
        response.writeHead(303, { Location: flow.returnTo });
        response.end();
      } catch {
        // Never return Google's token, account details, or verifier error to public clients.
        refuse(response, "rejected");
      }
    },
  };
}
