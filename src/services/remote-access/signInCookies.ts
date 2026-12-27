import type { IncomingMessage } from "node:http";

/** Undefined when it is missing or sent twice. */
export const readCookie = (request: IncomingMessage, name: string) => {
  const matches = (request.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`));
  return matches.length === 1 ? matches[0]?.slice(name.length + 1) : undefined;
};

export const httpOnlyCookie = (
  name: string,
  value: string,
  seconds: number,
  sameSite: "Strict" | "Lax" | "None",
) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=${seconds}`;
