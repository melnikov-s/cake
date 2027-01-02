import { describe, expect, it } from "vitest";
import type { TaskInputReference } from "../../../src/contracts/conversations/task-input";
import type { WidgetChatMessage } from "../../../src/contracts/widgets/widget-view";
import { joinTurns } from "../../../src/renderer/lib/join-widget-turns";

const png = (name: string) => new File([name], name, { type: "image/png" });
const turn = (
  id: string,
  text: string,
  images: readonly Blob[] = [],
  userImages: readonly File[] = [],
  repeated: readonly TaskInputReference[] = [],
) => ({
  message: { id, text, images, userImages, format: "markdown" } satisfies WidgetChatMessage,
  repeated,
});
const stored = (id: string, name: string): TaskInputReference => ({
  kind: "input",
  id,
  name,
  mimeType: "image/png",
  byteLength: 4,
});
const names = (images: readonly Blob[] = []) =>
  images.map((image) => (image instanceof File ? image.name : "unnamed"));

describe("joining the turns of a widget", () => {
  it("leaves a single turn as the widget wrote it", () => {
    const only = turn("1", "move[^1]\n\n[^1]: ![](mark.png)", [png("board.png")]);
    expect(joinTurns([only])).toBe(only);
  });

  it("gives an earlier part new names where a later part uses the same ones", () => {
    const { message, known } = joinTurns([
      turn(
        "1",
        "move[^1] this[^2]\n\n[^1]: ![](mark-1.png) Client\n[^2]: API\n\n<!-- board.png, not board.png.old -->",
        [png("board.png")],
        [png("mark-1.png")],
      ),
      turn("2", "over[^1]\n\n[^1]: ![](mark-1.png)", [png("board.png")], [png("mark-1.png")]),
    ]);
    expect(message).toMatchObject({ id: "2", format: "markdown" });
    expect(message.text).toBe(
      [
        "move[^1-1] this[^2]",
        "[^1-1]: ![](mark-1-1.png) Client\n[^2]: API",
        "<!-- board-1.png, not board.png.old -->",
        "<!-- Cake joined parts that the widget wrote one after another. Renamed in the part above: board.png is now board-1.png, mark-1.png is now mark-1-1.png, [^1] is now [^1-1]. -->",
        "over[^1]",
        "[^1]: ![](mark-1.png)",
      ].join("\n\n"),
    );
    expect(names(message.images)).toEqual(["board-1.png", "board.png"]);
    expect(names(message.userImages)).toEqual(["mark-1-1.png", "mark-1.png"]);
    expect(known).toEqual(new Set(["board.png", "mark-1.png"]));
  });

  it("keeps every name apart when a new one is used already", () => {
    const { message } = joinTurns([
      turn("1", "![](board.png) ![](board-1.png)", [png("board.png"), png("board-1.png")]),
      turn("2", "![](board.png)", [png("board.png")]),
      turn("3", "![](board.png)", [png("board.png")]),
    ]);
    const all = names(message.images);
    expect(new Set(all).size).toBe(4);
    const shown = [...message.text.matchAll(/!\[\]\((.*?)\)/g)].map(([, name]) => name);
    expect(shown).toEqual(all);
  });

  it("never renames a repeated picture, and adds it once", () => {
    const earlier = stored("a", "board.png");
    const { message, repeated, known } = joinTurns([
      turn("1", "first, board.png", [], [], [earlier]),
      turn("2", "second, board.png", [png("board.png")]),
    ]);
    expect(repeated).toEqual([earlier]);
    expect(names(message.images)).toEqual(["board-1.png"]);
    expect(message.text).toContain("first, board.png\n\nsecond, board-1.png");
    // The last turn called another picture by this name.
    expect(known).toEqual(new Set());
    expect(
      joinTurns([turn("1", "a", [], [], [earlier]), turn("2", "b", [], [], [earlier])]),
    ).toMatchObject({ repeated: [earlier], known: new Set(["board.png"]) });
  });

  it("names the unnamed pictures of each part, and keeps the latest that one message can have", () => {
    const blobs = Array.from({ length: 12 }, () => new Blob(["x"], { type: "image/png" }));
    const { message } = joinTurns([turn("1", "image-12.png", blobs), turn("2", "b", blobs)]);
    expect(message.text).toContain("image-12-1.png");
    expect(message.images).toHaveLength(20);
    expect(names(message.images).slice(-12)).toEqual(
      blobs.map((_, index) => `image-${index + 1}.png`),
    );
  });

  it("joins plain text without touching it", () => {
    const plain = (id: string) => ({
      message: { id, text: `[^1] board.png ${id}`, images: [png("board.png")] },
      repeated: [],
    });
    expect(joinTurns([plain("1"), plain("2")]).message).toMatchObject({
      id: "2",
      text: "[^1] board.png 1\n\n[^1] board.png 2",
      images: [expect.any(File), expect.any(File)],
    });
  });
});
