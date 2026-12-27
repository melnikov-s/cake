import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const RANDOM = 16;
const EXPIRES = 6;
const MAC = 32;

/**
 * Single-use challenges that need no memory until somebody has proved who they are. Whoever opens
 * the sign-in page gets one, so keeping them would let strangers fill the memory or push out the
 * owner's. A key that lives as long as the listener signs each for one purpose and browser.
 */
export function makeSignInChallenges(options: {
  readonly lifetime: number;
  readonly now: () => number;
}) {
  const { lifetime, now } = options;
  const key = randomBytes(32);
  const used = new Map<string, number>();
  const sign = (body: Buffer, purpose: string, browser: string) =>
    createHmac("sha256", key)
      .update(JSON.stringify([purpose, browser]))
      .update(body)
      .digest();

  return {
    issue(purpose: string, browser: string) {
      const body = Buffer.alloc(RANDOM + EXPIRES);
      randomBytes(RANDOM).copy(body);
      body.writeUIntBE(now() + lifetime, RANDOM, EXPIRES);
      return Buffer.concat([body, sign(body, purpose, browser)]);
    },
    check(challenge: string, purpose: string, browser: string): "valid" | "expired" | "unknown" {
      const bytes = Buffer.from(challenge, "base64url");
      // Only the one spelling, because `used` compares text.
      if (bytes.length !== RANDOM + EXPIRES + MAC || bytes.toString("base64url") !== challenge)
        return "unknown";
      const body = bytes.subarray(0, RANDOM + EXPIRES);
      if (!timingSafeEqual(bytes.subarray(RANDOM + EXPIRES), sign(body, purpose, browser)))
        return "unknown";
      return used.has(challenge) || body.readUIntBE(RANDOM, EXPIRES) <= now() ? "expired" : "valid";
    },
    /** Call once the answer to it is verified. False when another request was first. */
    use(challenge: string) {
      for (const [earlier, expires] of used) if (expires <= now()) used.delete(earlier);
      if (used.has(challenge)) return false;
      used.set(challenge, now() + lifetime);
      return true;
    },
  };
}
