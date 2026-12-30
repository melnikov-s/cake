import { Context, Effect, Layer } from "effect";

/** Trusted process-local identity. Native WebContents IDs and socket IDs are never client IDs. */
export class ClientConnections extends Context.Service<
  ClientConnections,
  {
    /** `openedBy` is the window that opened a window without navigation of its own. */
    readonly desktop: (nativeId: number, openedBy?: number) => number;
    readonly socket: () => number;
    readonly remoteDesktop: (connectionId: number) => void;
    readonly nativeId: (connectionId: number) => number | undefined;
    readonly forNative: (nativeId: number) => number | undefined;
    /** The window that this Cake process opened first, while it is open. Undefined without one. */
    readonly startupWindow: () => number | undefined;
    /** Notes which signed-in browser a network connection belongs to. */
    readonly signedIn: (connectionId: number, signInId: string) => void;
    /** The device of an open connection, the same after it reconnects if Cake can know that: this
     * computer, or a signed-in browser. */
    readonly device: (connectionId: number) => string | undefined;
    /** The latest open connection of a device. */
    readonly onDevice: (device: string) => number | undefined;
    readonly kind: (connectionId: number) => "desktop" | "browser" | undefined;
    /** The window that carries out this one's window commands, such as opening a chat. */
    readonly commandWindow: (connectionId: number) => number;
    readonly signal: (connectionId: number) => AbortSignal;
    readonly release: (connectionId: number) => void;
  }
>()("cake/services/clients/ClientConnections") {}

export const ClientConnectionsLive = Layer.effect(
  ClientConnections,
  Effect.gen(function* () {
    let sequence = 0;
    const clients = new Map<
      number,
      {
        kind: "desktop" | "browser";
        nativeId?: number;
        openedBy?: number;
        signInId?: string;
        lifetime: AbortController;
      }
    >();
    const natives = new Map<number, number>();
    let startupWindow: number | undefined;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const client of clients.values()) client.lifetime.abort();
        clients.clear();
        natives.clear();
      }),
    );
    const allocate = () => {
      if (sequence === Number.MAX_SAFE_INTEGER)
        throw new Error("Client connection identity exhausted");
      return ++sequence;
    };
    const commandWindow = (id: number): number => {
      const openedBy = clients.get(id)?.openedBy;
      if (openedBy === undefined) return id;
      if (clients.has(openedBy)) return commandWindow(openedBy);
      const other = [...clients].find(
        ([, client]) => client.nativeId !== undefined && client.openedBy === undefined,
      );
      return other?.[0] ?? id;
    };
    const device = (id: number) => {
      const client = clients.get(id);
      if (!client) return undefined;
      if (client.nativeId !== undefined) return "this computer";
      return client.signInId === undefined ? `connection:${id}` : `sign-in:${client.signInId}`;
    };
    return ClientConnections.of({
      desktop: (nativeId, openedBy) => {
        const existing = natives.get(nativeId);
        if (existing !== undefined) return existing;
        const id = allocate();
        clients.set(id, { kind: "desktop", nativeId, openedBy, lifetime: new AbortController() });
        natives.set(nativeId, id);
        startupWindow ??= id;
        return id;
      },
      socket: () => {
        const id = allocate();
        clients.set(id, { kind: "browser", lifetime: new AbortController() });
        return id;
      },
      remoteDesktop: (id) => {
        const client = clients.get(id);
        if (client?.kind === "browser") client.kind = "desktop";
      },
      signedIn: (id, signInId) => {
        const client = clients.get(id);
        if (client) client.signInId = signInId;
      },
      device,
      onDevice: (wanted) =>
        [...clients].findLast(
          ([id, client]) => client.openedBy === undefined && device(id) === wanted,
        )?.[0],
      nativeId: (id) => {
        const client = clients.get(id);
        return client?.kind === "desktop" ? client.nativeId : undefined;
      },
      forNative: (id) => natives.get(id),
      startupWindow: () =>
        startupWindow !== undefined && clients.has(startupWindow) ? startupWindow : undefined,
      kind: (id) => clients.get(id)?.kind,
      commandWindow,
      signal: (id) => clients.get(id)?.lifetime.signal ?? AbortSignal.abort(),
      release: (id) => {
        const client = clients.get(id);
        if (client?.kind === "desktop" && client.nativeId !== undefined)
          natives.delete(client.nativeId);
        clients.delete(id);
        client?.lifetime.abort();
      },
    });
  }),
);
