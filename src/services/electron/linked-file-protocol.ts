import { protocol } from "electron";
import { linkedFileScheme } from "../../contracts/filesystem/linked-file-address";
import { serveLinkedFile } from "../filesystem/linked-files";

/** The listener of a remote Cake, which has the files. */
export const linkedFileHost = (remoteEndpoint: string) => {
  const endpoint = new URL(remoteEndpoint);
  endpoint.protocol = endpoint.protocol === "wss:" ? "https:" : "http:";
  return endpoint.origin;
};

/** Streams media to the desktop's player, also from a remote Cake. */
export function handleLinkedFileScheme(remoteEndpoint?: string) {
  protocol.handle(linkedFileScheme, async (request) => {
    const url = new URL(request.url);
    const address = `${url.pathname}${url.search}`;
    const range = request.headers.get("range");
    if (!remoteEndpoint) {
      const { status, headers, body } = await serveLinkedFile(address, {
        method: request.method,
        range,
      });
      return new Response(body ?? null, { status, headers });
    }
    try {
      return await fetch(new URL(address, linkedFileHost(remoteEndpoint)), {
        headers: range ? { range } : {},
        signal: request.signal,
        redirect: "error",
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
    } catch {
      return new Response("Cake is not reachable", { status: 503 });
    }
  });
}
