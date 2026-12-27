import { Socket } from "node:net";

const isLoopback = (host: string) => /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/i.test(host);

/** Every Node connection in this process goes through here, `fetch` included. */
export function allowOnlyLoopback() {
  const blocked: string[] = [];
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
    // Node calls this with (options), (port, host), (path) or an already normalized array.
    const [first, second] = Array.isArray(args[0]) ? args[0] : args;
    const options = first as { host?: string; path?: string | null } | number | string;
    const host =
      typeof options === "object"
        ? options.path
          ? undefined
          : (options.host ?? "localhost")
        : typeof options === "number"
          ? typeof second === "string"
            ? second
            : "localhost"
          : undefined;
    if (host === undefined || isLoopback(host)) return Reflect.apply(connect, this, args) as Socket;
    blocked.push(host);
    // Cake sees what it would see on a computer without a connection.
    const refused = new Error(`Full-app tests have no network: ${host}`);
    process.nextTick(() => this.destroy(Object.assign(refused, { code: "ENETUNREACH" })));
    return this;
  } as typeof connect;
  return { blocked, restore: () => void (Socket.prototype.connect = connect) };
}
