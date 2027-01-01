/**
 * A board that joins voice mode: strokes with their times, and one message for each turn. A stroke
 * that was begun after the last word goes with the turn as "[^3 later]", and again with the next one.
 * Clear drops the strokes that are finished.
 */
export const boardWidget = `
<div id="board" style="width: 300px; height: 200px"></div><p id="shown"></p>
<script>(() => {
  const { actions, voiceMode, dictation } = globalThis.cake;
  const board = document.querySelector("#board");
  let strokes = [];
  let stroke;
  let numbered = 0;
  board.addEventListener("pointerdown", () => { stroke = { start: voiceMode.timeAt() }; voiceMode.hold(true); });
  addEventListener("pointerup", () => { if (stroke) strokes.push(stroke); stroke = undefined; voiceMode.hold(false); });
  const onTurn = async ({ id, words, untimed, spokenUntilMs, earlierImages }) => {
    const taken = strokes;
    for (const mark of taken) mark.number ??= ++numbered;
    strokes = taken.filter(({ start }) => start > spokenUntilMs);
    const tag = (mark) => "[^" + mark.number + (mark.start > spokenUntilMs ? " later" : "") + "]";
    await globalThis.widget.writing;
    const text = words.map((word, index) => {
      const from = words[index - 1]?.endMs ?? -Infinity;
      return word.text + taken.filter(({ start }) => start > from && start <= word.endMs).map(tag).join("");
    });
    const after = taken.filter(({ start }) => start > (words.at(-1)?.endMs ?? -Infinity));
    const pictures = globalThis.widget.pictures?.({ id, earlierImages, marks: taken.length });
    return { markdown: [untimed, ...text, ...after.map(tag)].filter(Boolean).join(" "), ...pictures };
  };
  const onClear = () => { strokes = []; };
  const show = () => {
    const { on, phase, turns, answered } = voiceMode.getSnapshot();
    document.querySelector("#shown").textContent = (on ? "on " : "off ") + phase + " " + turns + " " + answered;
    void actions.set(phase === "idle" ? [
      { id: "voice", label: "Voice mode", onSelect: () => voiceMode.start({ onTurn, onClear }) },
      { id: "record", label: "Record", onSelect: dictation.start },
    ] : [{ id: "undo", label: "Undo mark", icon: "undo", onSelect: () => { strokes.pop(); } }]);
  };
  voiceMode.subscribe(show);
  show();
  globalThis.widget = { start: () => voiceMode.start({ onTurn, onClear }) };
})()</script>`;
