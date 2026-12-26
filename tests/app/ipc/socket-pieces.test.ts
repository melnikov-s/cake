import { describe, expect, it } from "vitest";
import { pieceSplitter } from "../../../src/ipc/transport/pieceSplitter";
import { KEPT, KeptPieces, pieceJoiner } from "../../../src/ipc/transport/socketPieces";

const chat = (messages: number, change?: number) =>
  JSON.stringify(
    Array.from({ length: messages }, (_, index) => ({
      id: `message-${index}`,
      text: `${index === change ? "Changed" : "Answer"} ${index * 7919} 🍰 `.repeat(
        20 + (index % 9),
      ),
    })),
  );
const size = (frames: readonly string[]) => frames.reduce((sum, frame) => sum + frame.length, 0);

/** One connection of a page that keeps `kept` from one connection to the next. */
const connect = (kept: KeptPieces<string>) => {
  const splitter = pieceSplitter();
  splitter.accept(KEPT + kept.ids.join(""));
  const join = pieceJoiner(kept);
  return (message: string) => {
    const frames = splitter.split(message);
    const received = frames.flatMap((frame) => join(frame) ?? []);
    expect(received).toEqual([message]);
    return size(frames);
  };
};

describe("large messages to a page", () => {
  it("arrive whole at every length, also when a cut meets an emoji", () => {
    const send = connect(new KeptPieces());
    for (const length of [0, 1, 16_384, 16_385, 40_000, 65_536, 200_000]) {
      send(`"${"🍰".repeat(length / 2)}"`);
      send(`"x${"🍰".repeat(length / 2)}"`);
      send(chat(Math.ceil(length / 400)));
    }
  });

  it("are not sent again after a reconnect when the page still has them", () => {
    const kept = new KeptPieces<string>();
    const full = connect(kept)(chat(1_000));
    expect(full).toBeGreaterThan(300_000);
    expect(connect(kept)(chat(1_000))).toBeLessThan(full / 50);
    // One message changed and a new one arrived.
    expect(connect(kept)(chat(1_001, 400))).toBeLessThan(full / 10);
  });

  it("are not repeated within one connection", () => {
    const send = connect(new KeptPieces());
    const full = send(chat(1_000));
    expect(send(chat(1_001))).toBeLessThan(full / 10);
  });

  it("arrive whole when the page has to forget what it held", () => {
    const kept = new KeptPieces<string>();
    let send = connect(kept);
    for (let round = 0; round < 12; round += 1) {
      send(`${round}${chat(1_500).replaceAll("Answer", `Answer ${round}`)}`);
      expect(kept.ids.length).toBeLessThanOrEqual(KeptPieces.LIMIT);
      if (round % 3 === 0) send = connect(kept);
      send(chat(1_000));
    }
  });

  it("are refused when a piece is missing, instead of showing a wrong chat", () => {
    const splitter = pieceSplitter();
    splitter.split(chat(1_000));
    const join = pieceJoiner();
    expect(() => splitter.split(chat(1_000)).forEach((frame) => join(frame))).toThrow();
  });
});
