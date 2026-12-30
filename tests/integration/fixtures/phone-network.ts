import type { Duplex, Readable, Writable } from "node:stream";

/** One WebSocket as the phone's network carried it. */
interface PhoneConnection {
  readonly openedAt: number;
  closedAt?: number;
  bytesDown: number;
  bytesUp: number;
  receivedFromPhone: number;
  cut(): void;
}

/**
 * The network between a phone and Cake, below WebSocket messages: it carries bytes, so one large
 * message arrives slowly instead of late. Playwright's own routing only sees whole messages.
 */
export function phoneNetwork() {
  const connections: PhoneConnection[] = [];
  // Keep blocked bytes in order and wake the transfer on reconnect or close.
  const gate = () => {
    let blocked: ReturnType<typeof Promise.withResolvers<void>> | undefined;
    return {
      get silent() {
        return blocked !== undefined;
      },
      set silent(value: boolean) {
        if (value) blocked ??= Promise.withResolvers<void>();
        else {
          blocked?.resolve();
          blocked = undefined;
        }
      },
      resumed: () => blocked?.promise,
    };
  };
  const down = gate(),
    up = gate();
  const conditions = {
    /** Undefined means unlimited. */
    downBytesPerSecond: undefined as number | undefined,
    upBytesPerSecond: undefined as number | undefined,
    delayMs: 0,
    /** Nothing arrives in this direction any more, but no side learns that. */
    get silentDown() {
      return down.silent;
    },
    set silentDown(value: boolean) {
      down.silent = value;
    },
    get silentUp() {
      return up.silent;
    },
    set silentUp(value: boolean) {
      up.silent = value;
    },
    /** New connections are refused. */
    offline: false,
  };
  /** When the shared downlink is free again. Pages load several files at once. */
  let downlinkFree = 0;

  const carry = (
    from: Duplex,
    to: Duplex,
    rate: () => number | undefined,
    resumed: () => Promise<void> | undefined,
    count: (bytes: number) => void,
  ) => {
    const waiting: { data: Buffer; at: number }[] = [];
    let running = false;
    let freeAt = 0;
    const run = async () => {
      if (running) return;
      running = true;
      while (waiting.length && !to.destroyed) {
        const next = waiting[0]!;
        // test-time: process — This network simulator paces real WebKit traffic to model latency and bandwidth.
        const early = next.at - Date.now();
        // test-time: process — This network simulator paces real WebKit traffic to model latency and bandwidth.
        if (early > 0) await new Promise((done) => setTimeout(done, early));
        const blocked = resumed();
        if (blocked) {
          const closed = Promise.withResolvers<void>();
          to.once("close", closed.resolve);
          try {
            await Promise.race([blocked, closed.promise]);
          } finally {
            to.off("close", closed.resolve);
          }
          continue;
        }
        const limit = rate();
        const size = limit ? Math.max(1, Math.ceil(limit / 20)) : next.data.length;
        const piece = next.data.subarray(0, size);
        next.data = next.data.subarray(size);
        if (!next.data.length) waiting.shift();
        count(piece.length);
        to.write(piece);
        // Timers are coarse, so small pieces share one wait instead of each taking a whole one.
        if (limit) {
          // test-time: process — This network simulator paces real WebKit traffic to model latency and bandwidth.
          freeAt = Math.max(freeAt, Date.now()) + (piece.length / limit) * 1000;
          // test-time: process — This network simulator paces real WebKit traffic to model latency and bandwidth.
          const wait = freeAt - Date.now();
          // test-time: process — This network simulator paces real WebKit traffic to model latency and bandwidth.
          if (wait > 4) await new Promise((done) => setTimeout(done, wait));
        }
      }
      running = false;
      if (!waiting.length) from.resume();
    };
    from.on("data", (data: Buffer) => {
      waiting.push({ data, at: Date.now() + conditions.delayMs });
      // A real network holds little, so the sender notices that it is slow.
      if (waiting.reduce((sum, item) => sum + item.data.length, 0) > 64 * 1024) from.pause();
      void run();
    });
  };

  return {
    conditions,
    connections,
    /** Carries a page's file. `silentDown` and `offline` only concern WebSockets. */
    download: async (from: Readable, to: Writable) => {
      // test-time: process — This network simulator paces real WebKit traffic to model latency and bandwidth.
      await new Promise((done) => setTimeout(done, conditions.delayMs * 2));
      for await (const chunk of from) {
        // SAFETY: a response without an encoding yields Buffers.
        let rest = chunk as Buffer;
        while (rest.length && !to.destroyed) {
          const rate = conditions.downBytesPerSecond;
          const piece = rest.subarray(0, rate ? Math.max(1, Math.ceil(rate / 50)) : rest.length);
          rest = rest.subarray(piece.length);
          if (rate) {
            // test-time: process — This network simulator paces real WebKit traffic to model latency and bandwidth.
            downlinkFree = Math.max(downlinkFree, Date.now()) + (piece.length / rate) * 1000;
            // test-time: process — This network simulator paces real WebKit traffic to model latency and bandwidth.
            const wait = downlinkFree - Date.now();
            // test-time: process — This network simulator paces real WebKit traffic to model latency and bandwidth.
            if (wait > 1) await new Promise((done) => setTimeout(done, wait));
          }
          to.write(piece);
        }
      }
      to.end();
    },
    current: () => connections.findLast((connection) => connection.closedAt === undefined),
    /** Ends every open connection without a closing handshake, as a lost signal does. */
    cut: () => {
      for (const connection of connections) if (connection.closedAt === undefined) connection.cut();
    },
    tunnel: (phone: Duplex, cake: Duplex) => {
      const connection: PhoneConnection = {
        openedAt: Date.now(),
        bytesDown: 0,
        bytesUp: 0,
        receivedFromPhone: 0,
        cut: () => {
          connection.closedAt ??= Date.now();
          phone.destroy();
          cake.destroy();
        },
      };
      connections.push(connection);
      phone.on("data", (data: Buffer) => {
        connection.receivedFromPhone += data.length;
      });
      phone.on("close", () => (connection.closedAt ??= Date.now()));
      carry(
        phone,
        cake,
        () => conditions.upBytesPerSecond,
        up.resumed,
        (bytes) => (connection.bytesUp += bytes),
      );
      carry(
        cake,
        phone,
        () => conditions.downBytesPerSecond,
        down.resumed,
        (bytes) => (connection.bytesDown += bytes),
      );
    },
  };
}
export type PhoneNetwork = ReturnType<typeof phoneNetwork>;
