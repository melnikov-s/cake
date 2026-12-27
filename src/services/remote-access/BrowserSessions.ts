import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import type { RemoteSession } from "../../contracts/desktop/desktop-sharing-data";
import type { SignInEndReason, SignInRefusal } from "../../contracts/desktop/signed-in-browsers";
import { deviceName } from "../../domain/remote-access/deviceName";
import type { LiveSignIn, SignInEvent } from "../../domain/remote-access/signInHistory";
import { httpOnlyCookie, readCookie } from "./signInCookies";

const sessionCookie = "__Host-cake-session";
/** Names who signed in for the page, which must not send another person's messages. */
const accountCookie = "__Host-cake-account";
const SESSION_LIFETIME = 7 * 24 * 60 * 60 * 1000;
/** Bounds the memory. Only people who may sign in ever get one. */
const MAX_SESSIONS = 128;

/** What let a browser in. Removing it ends every sign-in that it gave. */
export type SignInAccount =
  | { readonly type: "google"; readonly email: string }
  | { readonly type: "passkey"; readonly id: string };

export interface SignInReports {
  readonly newSignInsStopped: () => boolean;
  readonly record: (event: SignInEvent) => void;
  /** A browser connected or disconnected. */
  readonly changed: () => void;
}

interface Session {
  readonly id: string;
  readonly account: SignInAccount;
  readonly device: string;
  readonly signedInAt: number;
  lastActiveAt: number;
  readonly expires: number;
  readonly sockets: Set<Socket>;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** Sessions are kept by this hash, so what leaves the process can't be used to sign in. */
const sessionKey = (secret: string) => createHash("sha256").update(secret).digest("base64url");
/** Readable by the page, and never evidence of who the request comes from. */
const pageAccountCookie = (value: string, seconds: number) =>
  `${accountCookie}=${value}; Path=/; Secure; SameSite=Lax; Max-Age=${seconds}`;

const accountOf = ({ email, passkeyId }: RemoteSession): SignInAccount | undefined => {
  if (passkeyId !== undefined) return { type: "passkey", id: passkeyId };
  return email === undefined ? undefined : { type: "google", email };
};

/** The signed-in browsers of one listener, and their connections, whichever way they signed in.
 * This is authoritative, ephemeral state, not a cache. Quitting or turning sharing off revokes all
 * of it. Only a restart that updates Cake passes it on. */
export function makeBrowserSessions(options: {
  /** Asked again for every request. */
  readonly allowed: (account: SignInAccount) => boolean;
  readonly describe: (account: SignInAccount) => {
    readonly account: string;
    readonly passkey?: true;
  };
  /** The same after a restart, and says nothing about the person. */
  readonly pageAccount: (account: SignInAccount) => string;
  readonly signIns: SignInReports;
  /** Signed in before Cake restarted itself. */
  readonly resumed?: ReadonlyArray<RemoteSession>;
  readonly now: () => number;
}) {
  const { allowed, describe, signIns, now } = options;
  const sessions = new Map<string, Session>();

  /** Without a reason, Cake is quitting, and an update may bring this sign-in back. */
  const revoke = (key: string, reason?: SignInEndReason) => {
    const session = sessions.get(key);
    if (!session) return;
    sessions.delete(key);
    clearTimeout(session.timer);
    for (const socket of session.sockets) socket.destroy();
    const { id, expires } = session;
    if (reason) signIns.record({ type: "ended", id, at: now(), expires, reason });
  };
  const keep = (key: string, session: Omit<Session, "sockets" | "timer">) => {
    const timer = setTimeout(() => revoke(key, "expired"), session.expires - now());
    timer.unref();
    sessions.set(key, { ...session, sockets: new Set(), timer });
  };
  const keepNew = (key: string, account: SignInAccount, device: string, expires: number) => {
    const id = randomUUID();
    const at = expires - SESSION_LIFETIME;
    keep(key, { id, account, device, signedInAt: at, lastActiveAt: at, expires });
    signIns.record({ type: "signed-in", id, ...describe(account), device, at });
  };
  for (const session of options.resumed ?? []) {
    const account = accountOf(session);
    const { key, expires, details } = session;
    if (!account || !allowed(account) || expires <= now()) continue;
    if (details) keep(key, { ...details, account, expires });
    else keepNew(key, account, deviceName(undefined), expires);
  }

  const keyOf = (request: IncomingMessage) => {
    const secret = readCookie(request, sessionCookie);
    return secret && sessionKey(secret);
  };
  const sessionFor = (request: IncomingMessage) => {
    const key = keyOf(request);
    const session = key && sessions.get(key);
    if (!session) return undefined;
    const expired = session.expires <= now();
    if (expired || !allowed(session.account)) {
      revoke(key, expired ? "expired" : "account-removed");
      return undefined;
    }
    session.lastActiveAt = now();
    return session;
  };
  const refusal = (account: SignInAccount): SignInRefusal | undefined => {
    if (!allowed(account)) return "not-approved";
    return signIns.newSignInsStopped() ? "stopped" : undefined;
  };

  return {
    refusal,
    /** Only for somebody who proved who they are, so that strangers can't invent entries. */
    recordRefusal(request: IncomingMessage, account: SignInAccount, reason: SignInRefusal) {
      signIns.record({
        type: "refused",
        id: randomUUID(),
        ...describe(account),
        device: deviceName(request.headers["user-agent"]),
        at: now(),
        reason,
      });
    },
    /** Signs this browser in and sets its cookies. Check `refusal` in the same turn. */
    admit(request: IncomingMessage, response: ServerResponse, account: SignInAccount) {
      const previous = keyOf(request);
      if (previous) revoke(previous, "signed-in-again");
      if (sessions.size >= MAX_SESSIONS) {
        const oldest = sessions.keys().next().value;
        if (oldest) revoke(oldest, "sign-in-limit");
      }
      const secret = randomBytes(32).toString("base64url");
      const device = deviceName(request.headers["user-agent"]);
      keepNew(sessionKey(secret), account, device, now() + SESSION_LIFETIME);
      const seconds = SESSION_LIFETIME / 1000;
      response.appendHeader("Set-Cookie", [
        httpOnlyCookie(sessionCookie, secret, seconds, "Lax"),
        pageAccountCookie(options.pageAccount(account), seconds),
      ]);
    },
    signedIn: (request: IncomingMessage) => sessionFor(request) !== undefined,
    /** The browser's own sign-out. */
    leave(request: IncomingMessage, response: ServerResponse) {
      const key = keyOf(request);
      if (key) revoke(key, "signed-out");
      response.appendHeader("Set-Cookie", [
        httpOnlyCookie(sessionCookie, "", 0, "Lax"),
        pageAccountCookie("", 0),
      ]);
    },
    /** Ties a connection to its sign-in, which closes it when it ends. */
    authorizeUpgrade(request: IncomingMessage) {
      const session = sessionFor(request);
      if (!session) return false;
      const { socket } = request;
      session.sockets.add(socket);
      signIns.changed();
      socket.once("close", () => {
        session.sockets.delete(socket);
        session.lastActiveAt = now();
        signIns.changed();
      });
      return true;
    },
    /** The sign-in behind an accepted connection that just sent a request. */
    activeOn(socket: Socket): string | undefined {
      for (const session of sessions.values())
        if (session.sockets.has(socket)) {
          session.lastActiveAt = now();
          return session.id;
        }
      return undefined;
    },
    /** Every browser without an ID. Closes its connections, and refuses its next request. */
    signOut(id?: string, reason: SignInEndReason = "signed-out") {
      for (const [key, session] of sessions)
        if (id === undefined || session.id === id) revoke(key, reason);
    },
    /** Signs out everybody whose account or passkey was removed. */
    endDisallowed() {
      for (const [key, session] of sessions)
        if (!allowed(session.account)) revoke(key, "account-removed");
    },
    browsers: (): ReadonlyArray<LiveSignIn> =>
      Array.from(
        sessions.values(),
        ({ id, account, device, signedInAt, lastActiveAt, sockets }) => ({
          id,
          ...describe(account),
          device,
          signedInAt,
          lastActiveAt,
          connected: sockets.size > 0,
        }),
      ),
    /** For the Cake that an update starts. */
    handoff: (): ReadonlyArray<RemoteSession> =>
      Array.from(sessions, ([key, session]) => {
        const { id, account, device, signedInAt, lastActiveAt, expires } = session;
        return {
          key,
          ...(account.type === "google" ? { email: account.email } : { passkeyId: account.id }),
          expires,
          details: { id, device, signedInAt, lastActiveAt },
        };
      }),
    close() {
      for (const key of sessions.keys()) revoke(key);
    },
  };
}
export type BrowserSessions = ReturnType<typeof makeBrowserSessions>;
