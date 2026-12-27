import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest();
const UP = 0x01;
const UV = 0x04;
const BACKUP_ELIGIBLE = 0x08;
const BACKED_UP = 0x10;
const ATTESTED = 0x40;

const head = (major: number, value: number) =>
  value < 24
    ? Buffer.from([(major << 5) | value])
    : value < 256
      ? Buffer.from([(major << 5) | 24, value])
      : Buffer.from([(major << 5) | 25, value >> 8, value & 255]);
/** The few CBOR types that an attestation needs. */
const cbor = (value: number | string | Buffer | Map<number | string, unknown>): Buffer => {
  if (typeof value === "number") return value < 0 ? head(1, -1 - value) : head(0, value);
  if (typeof value === "string")
    return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([
    head(5, value.size),
    ...[...value].flatMap(([key, entry]) => [cbor(key), cbor(entry as Parameters<typeof cbor>[0])]),
  ]);
};

/** What an attacker can change about an answer. */
export interface Claims {
  readonly origin?: string;
  readonly rpId?: string;
  readonly type?: string;
  readonly userVerified?: boolean;
  readonly counter?: number;
  readonly crossOrigin?: boolean;
}

/** An authenticator without a browser, so it answers whatever a test asks, also what no browser
 * would send. */
export function makeSoftwarePasskey(origin: string, { synced = true } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = randomBytes(20);
  const jwk = publicKey.export({ format: "jwk" });
  const authenticatorData = (claims: Claims, attested = Buffer.alloc(0)) => {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(claims.counter ?? 0);
    const flags =
      UP |
      (claims.userVerified === false ? 0 : UV) |
      (synced ? BACKUP_ELIGIBLE | BACKED_UP : 0) |
      (attested.length ? ATTESTED : 0);
    return Buffer.concat([
      sha256(claims.rpId ?? new URL(origin).hostname),
      Buffer.from([flags]),
      counter,
      attested,
    ]);
  };
  const clientData = (type: string, challenge: string, claims: Claims) =>
    Buffer.from(
      JSON.stringify({
        type: claims.type ?? type,
        challenge,
        origin: claims.origin ?? origin,
        crossOrigin: claims.crossOrigin ?? false,
      }),
    );
  const credential = (response: Record<string, string>) => ({
    id: id.toString("base64url"),
    rawId: id.toString("base64url"),
    type: "public-key",
    response,
  });
  return {
    id: id.toString("base64url"),
    create(challenge: string, claims: Claims = {}) {
      const key = cbor(
        new Map<number, unknown>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, Buffer.from(jwk.x ?? "", "base64url")],
          [-3, Buffer.from(jwk.y ?? "", "base64url")],
        ]),
      );
      const attested = Buffer.concat([Buffer.alloc(16), Buffer.from([0, id.length]), id, key]);
      return credential({
        clientDataJSON: clientData("webauthn.create", challenge, claims).toString("base64url"),
        attestationObject: cbor(
          new Map<string, unknown>([
            ["fmt", "none"],
            ["attStmt", new Map()],
            ["authData", authenticatorData(claims, attested)],
          ]),
        ).toString("base64url"),
      });
    },
    get(challenge: string, claims: Claims = {}) {
      const data = authenticatorData(claims);
      const client = clientData("webauthn.get", challenge, claims);
      return credential({
        clientDataJSON: client.toString("base64url"),
        authenticatorData: data.toString("base64url"),
        signature: sign("sha256", Buffer.concat([data, sha256(client)]), privateKey).toString(
          "base64url",
        ),
      });
    },
  };
}
export type SoftwarePasskey = ReturnType<typeof makeSoftwarePasskey>;
