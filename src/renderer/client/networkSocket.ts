import { Deferred, Effect, Predicate } from "effect";
import { Socket } from "effect/socket";
import {
  KEEP,
  KEPT,
  KeptPieces,
  MORE,
  PIECES_PROTOCOL,
  pieceJoiner,
} from "../../ipc/transport/socketPieces";

const CHECK_MS = 1_000;
const PING_MS = 10_000;
/** Without a byte or an answered ping for this long, the connection is gone. */
export const SILENT_MS = 20_000;
/** The same while somebody waits: the page woke up, or a message has to leave. */
export const CHECKED_SILENT_MS = 4_000;
const PONG = '{"_tag":"Pong"}';
/** Cake sends large messages in such frames. Its next answer waits behind them. */
const isPiece = (frame: string | Uint8Array) =>
  Predicate.isString(frame) && (frame[0] === MORE || frame[0] === KEEP || frame[0] === KEPT);
const OPENING_MS = 2_500;
const RETRY_MS = 250;
const MAX_RETRY_MS = 5_000;
/** Close code for a connection that stopped answering, for the server's log. */
const UNRESPONSIVE_CODE = 4000;

type Create = (address: string, protocols: string[]) => WebSocket;

/**
 * The page's connection to Cake. It opens a new socket whenever the last one ends. Arriving bytes
 * show that a socket still receives, and answered pings that it still sends.
 */
export function makeNetworkSocket(
  url: string,
  create: Create = (address, protocols) => new WebSocket(address, protocols),
) {
  let current: { ws: WebSocket; since: number; probe?: (again: boolean) => void } | undefined;
  /** Grows with the delay of this network, so that a slow answer does not end every connection. */
  let patience = CHECKED_SILENT_MS;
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
    /** Somebody waits for the next answer. */
    let checking = false;
    let deadline = checked + SILENT_MS;
    /** When the first ping without an answer left. */
    let asked: number | undefined;
    let unsent = ws.bufferedAmount;
    const alive = () => {
      deadline = Date.now() + (checking ? patience : SILENT_MS);
    };
    /** Something large is on its way, in front of the next ping or its answer. */
    const transferring = () => {
      if (asked !== undefined) asked = Date.now();
      alive();
    };
    const received = (frames: readonly (string | Uint8Array)[]) => {
      if (frames.includes(PONG)) {
        if (asked !== undefined)
          patience = Math.min(Math.max(CHECKED_SILENT_MS, (Date.now() - asked) * 3), SILENT_MS);
        asked = undefined;
        checking = false;
      }
      if (frames.some(isPiece)) transferring();
      else alive();
    };
    const ping = () => {
      pinged = Date.now();
      asked ??= pinged;
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ _tag: "Ping" }));
    };
    const probe = (again: boolean) => {
      // Several messages in a row must not put the decision off.
      if (checking && !again) return;
      checking = true;
      asked = undefined;
      ping();
      alive();
    };
    const check = () => {
      const now = Date.now();
      const slept = now - checked > CHECK_MS * 3;
      checked = now;
      // An upload that still drains is a sign of life too: the ping waits behind it.
      if (ws.bufferedAmount < unsent) transferring();
      unsent = ws.bufferedAmount;
      if (slept) return probe(true);
      if (now > deadline || (asked !== undefined && now - asked > SILENT_MS)) {
        patience = Math.min(patience * 2, SILENT_MS);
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
    return { received, silent: Deferred.await(silent) };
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
        const { received, silent } = yield* watch(ws);
        if (kept.ids.length) ws.send(KEPT + kept.ids.join(""));
        const join = pieceJoiner(kept);
        const pull: Socket.Reader["pull"] = Effect.gen(function* () {
          while (true) {
            const frames = yield* Effect.raceFirst(reader.pull, silent);
            received(frames);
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

  const findOut = (again: boolean) => {
    failures = 0;
    skipWait?.();
    if (!current) return;
    const { ws, since, probe } = current;
    if (ws.readyState === WebSocket.OPEN) probe?.(again);
    // An attempt that began before the network came back can hang until it times out.
    else if (ws.readyState === WebSocket.CONNECTING && Date.now() - since > OPENING_MS) ws.close();
  };

  return {
    socket,
    /** The page is visible or online again: find out now whether the connection survived. */
    wake: () => findOut(true),
    /** Somebody waits for an answer. A connection can be gone without the page having noticed. */
    confirm: () => findOut(false),
  };
}
