import { createHash } from "node:crypto";
import { ID_LENGTH, KEEP, KEPT, KeptPieces, LAST, MORE, splitIds } from "./socketPieces";

const PIECE_LENGTH = 16 * 1024;
/** Smaller messages are cheap to repeat. A streaming answer would fill the page's memory. */
const KEEP_FROM_LENGTH = 64 * 1024;
const MIN_KEPT_LENGTH = 512;
const CUT_MASK = (1 << 12) - 1;

/** Splits what Cake sends over one connection, and leaves out what the page already holds. */
export function pieceSplitter() {
  const kept = new KeptPieces<true>();
  return {
    /** The page's first frame names the pieces it kept from earlier connections. */
    accept: (frame: string) => {
      if (!frame.startsWith(KEPT)) return false;
      for (const id of splitIds(frame.slice(1))) kept.keep(id, true);
      return true;
    },
    split: (message: string): [string, ...string[]] => {
      if (message.length <= PIECE_LENGTH) return [message];
      const frames: string[] = [];
      if (message.length < KEEP_FROM_LENGTH) {
        for (let start = 0; start < message.length;) {
          const end = wholeCharacter(message, start + PIECE_LENGTH);
          frames.push(MORE + message.slice(start, end));
          start = end;
        }
        return closed(frames);
      }
      let known = "";
      const flush = () => {
        if (known) frames.push(KEPT + known);
        known = "";
      };
      for (const text of cutByContent(message)) {
        const id = createHash("sha256").update(text).digest("base64url").slice(0, ID_LENGTH);
        if (kept.use(id)) {
          known += id;
          continue;
        }
        flush();
        kept.keep(id, true);
        frames.push(KEEP + id + text);
      }
      flush();
      return closed(frames);
    },
  };
}

const closed = (frames: readonly string[]): [string, ...string[]] => {
  const [first, ...rest] = frames;
  return first === undefined ? [LAST] : [first, ...rest, LAST];
};

/** Each piece is encoded alone, so both halves of an emoji must stay together. */
const wholeCharacter = (message: string, end: number) => {
  if (end >= message.length) return message.length;
  const code = message.charCodeAt(end - 1);
  return code >= 0xd800 && code <= 0xdbff ? end - 1 : end;
};

/** Cuts where the last 32 characters say so. An insertion then changes only the pieces around it. */
function* cutByContent(message: string) {
  let start = 0;
  let hash = 0;
  for (let index = 0; index < message.length; index += 1) {
    hash = ((hash << 1) + GEAR[message.charCodeAt(index) & 0xff]!) | 0;
    const length = index + 1 - start;
    if (length < MIN_KEPT_LENGTH) continue;
    if (length < PIECE_LENGTH && (hash >>> 20) & CUT_MASK) continue;
    const end = wholeCharacter(message, index + 1);
    yield message.slice(start, end);
    start = end;
  }
  if (start < message.length) yield message.slice(start);
}

/** Fixed pseudo-random numbers, one per byte value. */
const GEAR = Array.from({ length: 256 }, (_, byte) =>
  createHash("sha256").update(String(byte)).digest().readInt32LE(),
);
