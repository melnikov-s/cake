import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type RequestListener,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect } from "node:net";
import { join } from "node:path";
import type { PhoneNetwork } from "./phone-network";

/** A local HTTPS server with the self-signed test certificate. */
export async function httpsServer(listener: RequestListener) {
  const [key, cert] = await Promise.all([
    readFile(join(import.meta.dirname, "preview-localhost.key")),
    readFile(join(import.meta.dirname, "preview-localhost.crt")),
  ]);
  const server = createHttpsServer({ key, cert }, listener);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    server,
    port: address.port,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

/** What Tailscale Serve tells Cake about a device in the tailnet. */
export const servedFrom = { "X-Forwarded-For": "100.101.102.103" };

/** Preserves the browser's Host, Origin and cookies, including for upgrades. Like Tailscale Serve,
 * it names a device in the tailnet. */
export async function httpsProxy(
  options: {
    onRequest?: (request: IncomingMessage) => void;
    rewriteResponse?: (request: IncomingMessage, headers: IncomingHttpHeaders) => void;
    /** Carries WebSocket and response bytes instead of the direct pipe. */
    network?: PhoneNetwork;
  } = {},
) {
  let port = 0;
  const { server, ...listening } = await httpsServer((incoming, outgoing) => {
    options.onRequest?.(incoming);
    const upstream = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path: incoming.url,
        method: incoming.method,
        headers: { ...incoming.headers, ...servedFrom },
      },
      (response) => {
        const headers = { ...response.headers };
        options.rewriteResponse?.(incoming, headers);
        outgoing.writeHead(response.statusCode ?? 502, headers);
        if (options.network)
          void options.network.download(response, outgoing).catch(() => outgoing.destroy());
        else response.pipe(outgoing);
      },
    );
    upstream.on("error", () => outgoing.destroy());
    incoming.pipe(upstream);
  });
  const tunnels = new Set<ReturnType<typeof connect>>();
  server.on("upgrade", (incoming, socket, head) => {
    if (options.network?.conditions.offline) {
      socket.destroy();
      return;
    }
    const upstream = connect(port, "127.0.0.1");
    tunnels.add(upstream);
    upstream.once("connect", () => {
      upstream.write(
        `${incoming.method} ${incoming.url} HTTP/${incoming.httpVersion}\r\n${incoming.rawHeaders.map((value, index) => `${value}${index % 2 ? "\r\n" : ": "}`).join("")}X-Forwarded-For: ${servedFrom["X-Forwarded-For"]}\r\n\r\n`,
      );
      if (head.length) upstream.write(head);
      if (options.network) options.network.tunnel(socket, upstream);
      else socket.pipe(upstream).pipe(socket);
    });
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
    socket.on("close", () => upstream.destroy());
    upstream.on("close", () => {
      socket.destroy();
      tunnels.delete(upstream);
    });
  });
  return {
    origin: `https://127.0.0.1:${listening.port}`,
    route: (backendPort: number) => {
      port = backendPort;
    },
    close: async () => {
      for (const tunnel of tunnels) tunnel.destroy();
      await listening.close();
    },
  };
}
