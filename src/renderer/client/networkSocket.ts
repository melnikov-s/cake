import { Deferred, Effect, Predicate, Scope } from "effect";
import { Socket } from "effect/socket";
import { KEPT, KeptPieces, PIECES_PROTOCOL, pieceJoiner } from "../../ipc/transport/socketPieces";

const CHECK_MS = 1_000;
const PING_MS = 10_000;
/** Without a single byte for this long, in either direction, the connection is gone. */
export const SILENT_MS = 20_000;
/** A phone that wakes up may hold a connection that ended while it slept. */
export const WAKE_SILENT_MS = 5_000;
const OPENING_MS = 2_500;
const RETRY_MS = 250;
const MAX_RETRY_MS = 5_000;
/** Close code for a connection that stopped answering, for the server's log. */
export const UNRESPONSIVE_CODE = 4000;

type Create = (address: string, protocols: string[]) => WebSocket;

/**
 * The page's connection to Cake. It opens a new socket whenever the last one ends, and decides by
 * arriving bytes, not by finished messages, whether a socket still works.
 */
export function makeNetworkSocket(
  url: string,
  create: Create = (address, protocols) => new WebSocket(address, protocols),
) {
  let current: { ws: WebSocket; since: number; probe?: () => void } | undefined;
  /** Failed attempts since a connection last worked. */
  let failures = 0;
  let skipWait: (() => void) | undefined;
  /** What the page still holds from earlier connections, so Cake does not send it again. */
  const kept = new KeptPieces<string>();

  const beforeRetry = Effect.callback<void>((resume) => {
    if (failures === 0) return resume(Effect.void);
    const finish = () => {
      clearTimeout(timer);
      skipWait = undefined;
      resume(Effect.void);
    };
    const timer = setTimeout(finish, Math.min(RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS));
    skipWait = finish;
    return Effect.sync(() => {
      clearTimeout(timer);
      skipWait = undefined;
    });
  });

  const watch = Effect.fn("NetworkSocket.watch")(function* (ws: WebSocket) {
    const silent = yield* Deferred.make<never, Socket.SocketError>();
    let checked = Date.now();
    let pinged = checked;
    let deadline = checked + SILENT_MS;
    let unsent = ws.bufferedAmount;
    const alive = () => {
      deadline = Date.now() + SILENT_MS;
    };
    const ping = () => {
      pinged = Date.now();
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ _tag: "Ping" }));
    };
    const probe = () => {
      deadline = Date.now() + WAKE_SILENT_MS;
      ping();
    };
    const check = () => {
      const now = Date.now();
      const slept = now - checked > CHECK_MS * 5;
      checked = now;
      // An upload that still drains is a sign of life too: the answer waits behind it.
      if (ws.bufferedAmount < unsent) alive();
      unsent = ws.bufferedAmount;
      if (slept) return probe();
      if (now > deadline) {
        ws.close(UNRESPONSIVE_CODE);
        Deferred.doneUnsafe(
          silent,
          Effect.fail(
            new Socket.SocketError({
              reason: new Socket.SocketReadError({ cause: new Error("No answer from Cake") }),
            }),
          ),
        );
      } else if (now - pinged >= PING_MS) ping();
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => setInterval(check, CHECK_MS)),
      (timer) => Effect.sync(() => clearInterval(timer)),
    );
    if (current?.ws === ws) current.probe = probe;
    return { alive, silent: Deferred.await(silent) };
  });

  const socket = Effect.gen(function* () {
    const base = yield* Socket.makeWebSocket(url, { protocols: [PIECES_PROTOCOL] }).pipe(
      Effect.provideService(Socket.WebSocketConstructor, (address, protocols) => {
        const ws = create(
          address,
          Predicate.isString(protocols) ? [protocols] : Array.isArray(protocols) ? protocols : [],
        );
        current = { ws, since: Date.now() };
        return ws;
      }),
    );
    return Socket.make({
      writer: base.writer,
      reader: Effect.gen(function* () {
        yield* beforeRetry;
        failures += 1;
        const reader = yield* base.reader;
        const ws = current?.ws;
        if (!ws) return yield* Effect.die("The socket opened without a WebSocket");
        const { alive, silent } = yield* watch(ws);
        if (kept.ids.length) ws.send(KEPT + kept.ids.join(""));
        const join = pieceJoiner(kept);
        const pull: Socket.Reader["pull"] = Effect.gen(function* () {
          while (true) {
            const frames = yield* Effect.raceFirst(reader.pull, silent);
            alive();
            failures = 1;
            const [first, ...rest] = yield* Effect.try({
              try: () =>
                frames.flatMap((frame) => {
                  const message = Predicate.isString(frame) ? join(frame) : frame;
                  return message === undefined ? [] : [message];
                }),
              // Start over with an empty memory instead of showing a wrong chat.
              catch: (cause) => {
                kept.clear();
                ws.close();
                return new Socket.SocketError({ reason: new Socket.SocketReadError({ cause }) });
              },
            });
            if (first !== undefined) return [first, ...rest] as const;
          }
        });
        return { ...reader, pull };
      }),
    });
  });

  return {
    socket: socket as Effect.Effect<Socket.Socket, never, Scope.Scope>,
    /** The page is visible or online again: find out now whether the connection survived. */
    wake: () => {
      failures = 0;
      skipWait?.();
      if (!current) return;
      const { ws, since, probe } = current;
      if (ws.readyState === WebSocket.OPEN) probe?.();
      // An attempt that began before the network came back can hang until it times out.
      else if (ws.readyState === WebSocket.CONNECTING && Date.now() - since > OPENING_MS)
        ws.close();
    },
  };
}
