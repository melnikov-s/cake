/**
 * How Cake sends large messages to a page that offers this WebSocket subprotocol.
 *
 * A browser only learns about a WebSocket message once all of it has arrived. In pieces, a slow
 * connection shows that it still works. The page also keeps the pieces of very large messages and
 * names them when it reconnects, so a long chat is not sent again when little of it changed.
 */
export const PIECES_PROTOCOL = "cake.pieces.v1";

/** The first character of a frame. JSON starts with none of them. */
export const MORE = "+";
export const LAST = ".";
/** A piece to keep: its ID, then its text. */
export const KEEP = "#";
/** The IDs of kept pieces. From the page: what it still holds, oldest first. */
export const KEPT = "=";
export const ID_LENGTH = 12;

/** Both sides forget the same pieces, because they see the same pieces in the same order. */
export class KeptPieces<Value> {
  static readonly LIMIT = 1024;
  private readonly pieces = new Map<string, Value>();

  get ids() {
    return [...this.pieces.keys()];
  }

  /** Finds a piece and marks it as the last one used. */
  use(id: string): Value | undefined {
    const value = this.pieces.get(id);
    if (value !== undefined) this.keep(id, value);
    return value;
  }

  keep(id: string, value: Value) {
    this.pieces.delete(id);
    this.pieces.set(id, value);
    if (this.pieces.size <= KeptPieces.LIMIT) return;
    for (const oldest of this.pieces.keys()) {
      this.pieces.delete(oldest);
      return;
    }
  }

  clear() {
    this.pieces.clear();
  }
}

export const splitIds = (ids: string) => ids.match(/.{12}/gs) ?? [];

/** Returns each message once it is complete. `kept` outlives the connection. */
export function pieceJoiner(kept = new KeptPieces<string>()) {
  let waiting: string[] = [];
  return (frame: string): string | undefined => {
    const body = frame.slice(1);
    switch (frame[0]) {
      case MORE:
        waiting.push(body);
        return undefined;
      case KEEP: {
        const text = body.slice(ID_LENGTH);
        kept.keep(body.slice(0, ID_LENGTH), text);
        waiting.push(text);
        return undefined;
      }
      case KEPT:
        for (const id of splitIds(body)) {
          const text = kept.use(id);
          if (text === undefined) throw new Error("Cake named a piece this page does not have");
          waiting.push(text);
        }
        return undefined;
      case LAST: {
        const message = waiting.join("") + body;
        waiting = [];
        return message;
      }
      default:
        return frame;
    }
  };
}
