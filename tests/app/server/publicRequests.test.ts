import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { expect, it } from "vitest";
import { isPublicRequest } from "../../../src/server/publicRequests";

const from = (remoteAddress: string, headers: Record<string, string> = {}) => {
  const socket = new Socket();
  Object.defineProperties(socket, {
    remoteAddress: { value: remoteAddress },
    localPort: { value: 4317 },
  });
  return Object.assign(new IncomingMessage(socket), {
    headers: { host: "192.168.1.10:4317", ...headers },
  });
};
const expected = { httpsHosts: new Set<string>(), proxyAuthenticates: false };

it.each([
  ["127.0.0.1", false],
  ["192.168.1.20", false],
  ["::ffff:192.168.1.20", false],
  ["172.16.4.4", false],
  ["100.64.0.7", false],
  ["fe80::1", false],
  ["fd7a:115c:a1e0::7", false],
  // A router that forwards the port keeps the visitor's address.
  ["203.0.113.9", true],
  ["::ffff:203.0.113.9", true],
  ["2001:db8::1", true],
])("a direct request from %s is public: %s", (address, isPublic) => {
  expect(isPublicRequest(from(address), expected)).toBe(isPublic);
});

it("treats another port in Host as a forwarder that says nothing about the sender", () => {
  expect(isPublicRequest(from("127.0.0.1", { host: "cake.example" }), expected)).toBe(true);
});
