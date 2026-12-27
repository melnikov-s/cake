import type { IncomingMessage } from "node:http";
import { BlockList, isIP } from "node:net";

const ranges = (...subnets: ReadonlyArray<readonly [string, number, "ipv4" | "ipv6"]>) => {
  const list = new BlockList();
  for (const [address, prefix, family] of subnets) list.addSubnet(address, prefix, family);
  return (address: string | undefined) => {
    const version = isIP(address ?? "");
    return (
      address !== undefined && version !== 0 && list.check(address, version === 6 ? "ipv6" : "ipv4")
    );
  };
};
const tailnet = ranges(["100.64.0.0", 10, "ipv4"], ["fd7a:115c:a1e0::", 48, "ipv6"]);
const privateNetwork = ranges(
  ["127.0.0.0", 8, "ipv4"],
  ["10.0.0.0", 8, "ipv4"],
  ["172.16.0.0", 12, "ipv4"],
  ["192.168.0.0", 16, "ipv4"],
  ["169.254.0.0", 16, "ipv4"],
  ["100.64.0.0", 10, "ipv4"],
  ["::1", 128, "ipv6"],
  ["fc00::", 7, "ipv6"],
  ["fe80::", 10, "ipv6"],
);

/** Tailscale sets this on every Funnel request, and removes what the visitor sent under its name. */
const funnelHeader = "tailscale-funnel-request";
const proxyHeaders = [
  "forwarded",
  "via",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "true-client-ip",
  "cf-connecting-ip",
  "cf-ray",
  "cdn-loop",
];
/** What `tailscale serve` sends. Any other mark means another proxy. */
const serveHeaders = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"];

export interface ProxyExpectations {
  /** Hosts that only an HTTPS proxy in front of Cake can answer for. */
  readonly httpsHosts: ReadonlySet<string>;
  /** The operator vouches that the proxy authenticates everyone. Funnel never does. */
  readonly proxyAuthenticates: boolean;
}

export const httpsHosts = (origins: ReadonlyArray<string | undefined>): ReadonlySet<string> =>
  new Set(
    origins.flatMap((origin) => (origin?.startsWith("https://") ? [new URL(origin).host] : [])),
  );

/**
 * Whether a request without sign-in may come from the public internet. Unknown proxies count as
 * public. Tailscale Serve replaces X-Forwarded-For with the address of the device in the tailnet;
 * tunnels add or put the visitor's. A forwarder that passes a visitor's bytes on unchanged (raw TCP)
 * can't be told apart from what the visitor claims, which is why sharing it needs sign-in.
 */
export function isPublicRequest(
  request: IncomingMessage,
  { httpsHosts, proxyAuthenticates }: ProxyExpectations,
): boolean {
  if (request.headers[funnelHeader] !== undefined) return true;
  if (proxyAuthenticates) return false;
  const host = request.headers.host?.toLowerCase() ?? "";
  const marks = proxyHeaders.filter((name) => request.headers[name] !== undefined);
  const addressed = URL.canParse(`http://${host}`) ? new URL(`http://${host}`) : undefined;
  const direct =
    marks.length === 0 &&
    !httpsHosts.has(host) &&
    Number(addressed?.port || 80) === request.socket.localPort;
  if (direct) return !privateNetwork(request.socket.remoteAddress);
  const client = request.headers["x-forwarded-for"];
  return (
    marks.some((name) => !serveHeaders.includes(name)) ||
    !tailnet(Array.isArray(client) ? undefined : client)
  );
}
