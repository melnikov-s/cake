import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";
import { decodeClientDataJSON } from "@simplewebauthn/server/helpers";
import { Effect, Option, Schema } from "effect";
import { signInReturn } from "../../contracts/application/page-address";
import { expectedCounter, type StoredPasskey } from "../../domain/remote-access/passkeys";
import { setupPath, type PasskeyRegistry } from "./PasskeyRegistry";
import { passkeySetupPage, passkeySignInPage } from "./passkeyPages";
import { makeSignInChallenges } from "./signInChallenges";
import { httpOnlyCookie, readCookie } from "./signInCookies";
import type { SignInPage } from "./signInPages";

/** Ties a challenge to the browser that asked for it. Says nothing about who that is. */
const browserCookie = "__Host-cake-passkey";
const CHALLENGE_LIFETIME = 10 * 60 * 1000;
/** Time to find the phone and scan the browser's own code with it. */
const PROMPT_TIMEOUT = 5 * 60 * 1000;
const MAX_BODY = 16_384;
/** Every current Apple, Google and Windows passkey has one of these. A fixed list, so that an
 * earlier Cake can still check what a later one accepted. */
const ALGORITHMS = [-7, -257];

const refusals = {
  rejected: "Cake couldn’t verify this passkey. You are not signed in.",
  expired: "This took too long. Try again.",
  setup: "This code no longer works. Show a new one in Cake’s Settings on the Mac.",
  unsaved: "Cake couldn’t save this passkey. Show a new code in Cake’s Settings on the Mac.",
} as const;
type Refusal = keyof typeof refusals;
interface ChallengeResult {
  refusal: Refusal;
  challenge: string;
}

const base64url = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]+$/),
  Schema.isMaxLength(MAX_BODY),
);
const credential = <Fields extends Schema.Struct.Fields>(response: Fields) =>
  Schema.Struct({
    id: base64url,
    rawId: base64url,
    type: Schema.Literal("public-key"),
    response: Schema.Struct(response),
  });
const setupCode = Schema.String.check(Schema.isMaxLength(64));
const SetupBody = Schema.Struct({ code: setupCode });
const CreateBody = Schema.Struct({
  code: setupCode,
  credential: credential({ clientDataJSON: base64url, attestationObject: base64url }),
});
const SignInBody = Schema.Struct({
  credential: credential({
    clientDataJSON: base64url,
    authenticatorData: base64url,
    signature: base64url,
  }),
});

/** No site may frame Cake's pages. The library lets a frame pass if the browser, like Safari, doesn't
 * say which site it was on. */
const framed = ({ response }: { readonly response: { readonly clientDataJSON: string } }) =>
  decodeClientDataJSON(response.clientDataJSON).crossOrigin === true;

const readBody = async <S extends Schema.ConstraintDecoder<unknown>>(
  request: IncomingMessage,
  body: S,
): Promise<Option.Option<S["Type"]>> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.byteLength;
    if (size > MAX_BODY) return Option.none();
    chunks.push(bytes);
  }
  return Schema.decodeUnknownOption(Schema.fromJsonString(body))(
    Buffer.concat(chunks).toString("utf8"),
  );
};

type Reply =
  | PublicKeyCredentialCreationOptionsJSON
  | PublicKeyCredentialRequestOptionsJSON
  | { readonly message?: string };

export interface PasskeySignInOptions {
  /** Passkeys belong to this address. It must be HTTPS. */
  readonly origin: string;
  readonly registry: PasskeyRegistry;
  /** Names a device by what its browser says it is. */
  readonly deviceName: (userAgent: string | undefined) => string;
  /** Signs this browser in: sets its cookies. Returns why not, if it may not. Runs in the same
   * turn as the last check of the passkey, so a removal can't come in between. */
  readonly admit: (
    request: IncomingMessage,
    response: ServerResponse,
    passkey: Pick<StoredPasskey, "id" | "name">,
  ) => string | undefined;
  readonly now?: () => number;
}

/** The pages and requests that let a browser in with a passkey. Everything here is reachable by
 * strangers: nothing is kept for them, and no answer tells whether a passkey exists. */
export function makePasskeySignIn(options: PasskeySignInOptions) {
  const { origin, registry } = options;
  const rpID = new URL(origin).hostname;
  const now = options.now ?? Date.now;
  const challenges = makeSignInChallenges({ lifetime: CHALLENGE_LIFETIME, now });
  const setupPurpose = (setupId: string) => `create:${setupId}`;

  const browserOf = (request: IncomingMessage) => {
    const value = readCookie(request, browserCookie);
    return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
  };
  /** Keeps the browser's value, so that a second tab doesn't break the first. */
  const issue = (request: IncomingMessage, response: ServerResponse, purpose: string) => {
    const browser = browserOf(request) ?? randomBytes(32).toString("base64url");
    response.appendHeader(
      "Set-Cookie",
      httpOnlyCookie(browserCookie, browser, CHALLENGE_LIFETIME / 1000, "Strict"),
    );
    return new Uint8Array(challenges.issue(purpose, browser));
  };
  const signInOptions = (request: IncomingMessage, response: ServerResponse) =>
    generateAuthenticationOptions({
      rpID,
      challenge: issue(request, response, "get"),
      userVerification: "required",
      timeout: PROMPT_TIMEOUT,
    });

  const sendPage = (response: ServerResponse, { html, contentSecurityPolicy }: SignInPage) => {
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.setHeader("Content-Security-Policy", contentSecurityPolicy);
    response.end(html);
  };
  const send = (response: ServerResponse, status: number, body: Reply) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };
  const refuse = (response: ServerResponse, refusal: Refusal) =>
    send(response, 403, { message: refusals[refusal] });

  /** Remembers why, because the library only says that the challenge was wrong. */
  const challengeCheck = (request: IncomingMessage, purpose: string) => {
    const result: ChallengeResult = { refusal: "rejected", challenge: "" };
    const browser = browserOf(request);
    return {
      result,
      expectedChallenge: (challenge: string) => {
        // Without the cookie it has expired too.
        const state = browser ? challenges.check(challenge, purpose, browser) : "expired";
        if (state === "expired") result.refusal = "expired";
        result.challenge = challenge;
        return state === "valid";
      },
    };
  };

  const admit = (
    request: IncomingMessage,
    response: ServerResponse,
    passkey: Pick<StoredPasskey, "id" | "name">,
  ) => {
    const message = options.admit(request, response, passkey);
    if (message === undefined) send(response, 200, {});
    else send(response, 403, { message });
  };

  const beginSetup = async (
    request: IncomingMessage,
    response: ServerResponse,
    { code }: typeof SetupBody.Type,
  ) => {
    const setupId = registry.setupId(code, origin);
    if (!setupId) return refuse(response, "setup");
    const added = new Date(now()).toISOString().slice(0, 10);
    send(
      response,
      200,
      await generateRegistrationOptions({
        rpName: "Cake",
        rpID,
        // Tells it from a removed one that the device still offers.
        userName: `Cake, added ${added}`,
        challenge: issue(request, response, setupPurpose(setupId)),
        timeout: PROMPT_TIMEOUT,
        attestationType: "none",
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        excludeCredentials: registry.at(origin).map(({ credentialId }) => ({ id: credentialId })),
        supportedAlgorithmIDs: ALGORITHMS,
      }),
    );
  };

  const completeSetup = async (
    request: IncomingMessage,
    response: ServerResponse,
    { code, credential }: typeof CreateBody.Type,
  ) => {
    const setupId = registry.setupId(code, origin);
    if (!setupId) return refuse(response, "setup");
    const { result, expectedChallenge } = challengeCheck(request, setupPurpose(setupId));
    const verified = await verifyRegistrationResponse({
      response: { ...credential, clientExtensionResults: {} },
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      supportedAlgorithmIDs: ALGORITHMS,
    }).catch(() => undefined);
    if (!verified?.verified || framed(credential)) return refuse(response, result.refusal);
    const { credential: created, credentialDeviceType } = verified.registrationInfo;
    if (registry.at(origin).some(({ credentialId }) => credentialId === created.id))
      return refuse(response, "rejected");
    // From here on the code is used up, whatever happens next.
    const added = await Effect.runPromise(
      registry
        .completeSetup(code, origin, {
          credentialId: created.id,
          publicKey: Buffer.from(created.publicKey).toString("base64url"),
          counter: created.counter,
          synced: credentialDeviceType === "multiDevice",
          device: options.deviceName(request.headers["user-agent"]),
        })
        .pipe(Effect.option),
    );
    if (Option.isNone(added)) return refuse(response, "unsaved");
    if (!added.value) return refuse(response, "setup");
    admit(request, response, added.value);
  };

  const signIn = async (
    request: IncomingMessage,
    response: ServerResponse,
    { credential }: typeof SignInBody.Type,
  ) => {
    const passkey = registry.at(origin).find(({ credentialId }) => credentialId === credential.id);
    if (!passkey) return refuse(response, "rejected");
    const { result, expectedChallenge } = challengeCheck(request, "get");
    const verified = await verifyAuthenticationResponse({
      response: { ...credential, clientExtensionResults: {} },
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: passkey.credentialId,
        publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64url")),
        counter: expectedCounter(passkey),
      },
    }).catch(() => undefined);
    if (!verified?.verified || framed(credential)) return refuse(response, result.refusal);
    // No await from here to `admit`: a removal or a second use while checking must win.
    if (
      !challenges.use(result.challenge) ||
      !registry.recordUse(passkey.id, verified.authenticationInfo.newCounter)
    )
      return refuse(response, "rejected");
    admit(request, response, passkey);
  };

  type Handler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;
  const handlers = new Map<string, Handler>();
  const handle = <S extends Schema.ConstraintDecoder<unknown>>(
    path: string,
    schema: S,
    handler: (request: IncomingMessage, response: ServerResponse, body: S["Type"]) => Promise<void>,
  ) =>
    handlers.set(path, async (request, response) => {
      const body = await readBody(request, schema);
      if (Option.isNone(body)) return refuse(response, "rejected");
      await handler(request, response, body.value);
    });
  handle("/auth/passkey/options", Schema.Struct({}), async (request, response) =>
    send(response, 200, await signInOptions(request, response)),
  );
  handle("/auth/passkey/sign-in", SignInBody, signIn);
  handle("/auth/passkey/setup", SetupBody, beginSetup);
  handle("/auth/passkey/create", CreateBody, completeSetup);

  return {
    /** Invoked after exact Host validation. False when the request is for something else. */
    async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
      const url = request.url ?? "";
      if (request.method === "GET") {
        if (url === setupPath) {
          sendPage(response, passkeySetupPage);
          return true;
        }
        const returnTo = signInReturn(url);
        if (returnTo === undefined) return false;
        const publicKey = await signInOptions(request, response);
        sendPage(response, passkeySignInPage({ publicKey, returnTo }));
        return true;
      }
      const handler = request.method === "POST" ? handlers.get(url) : undefined;
      if (!handler) return false;
      // Another site can neither send this Origin nor, without permission, this content type.
      if (
        request.headers.origin !== origin ||
        request.headers["content-type"] !== "application/json"
      ) {
        refuse(response, "rejected");
        return true;
      }
      try {
        await handler(request, response);
      } catch {
        // Nothing about the failure is for strangers.
        if (!response.headersSent) refuse(response, "rejected");
        else response.destroy();
      }
      return true;
    },
  };
}
