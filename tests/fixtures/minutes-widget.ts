/** Minutes of a meeting: speech, time stamps, a photo and a tool, and nothing that is drawn. */
export const minutesWidget = `
<ol id="lines"></ol><p id="shown"></p>
<script>(() => {
  const marks = [];
  // Another view of these minutes must not use the same message ID.
  const opened = "minutes-" + Math.random();
  let round = 0;
  let view = { surface: null, chat: null };
  const { actions, dictation, chat } = globalThis.cake;
  const send = async () => {
    const { words, text } = await dictation.stop();
    const stamps = marks.map((at) => Math.round(at) + ":" + (words.findLast((w) => w.startMs <= at)?.text ?? "-"));
    const photo = new Blob([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (char) => char.charCodeAt(0))], { type: "image/png" });
    await chat.send({ id: opened + "-" + round, text: text + " | " + stamps.join(", "), images: [photo] });
    round += 1; marks.length = 0;
    await dictation.cancel();
  };
  const show = () => {
    const { phase, text } = dictation.getSnapshot();
    document.querySelector("#lines").textContent = text;
    document.querySelector("#shown").textContent = view.surface + " " + (view.chat?.title ?? "no chat");
    const open = phase !== "idle";
    if (view.surface === "chat" && !open) return actions.set([
      ...(view.canOpenFullscreen ? [{ id: "expand", label: "Take minutes full screen", icon: "microphone", async onSelect() { await cake.view.openFullscreen(); await dictation.start(); } }] : []),
      { id: "copy", label: "Copy minutes", icon: "copy", onSelect() {} },
    ]);
    return actions.set(open ? [
      phase === "starting" || phase === "recording"
        ? { id: "pause", label: "Pause", onSelect: dictation.pause }
        : { id: "resume", label: "Resume", onSelect: dictation.resume },
      { id: "stamp", label: "Mark this moment", pressed: marks.length > 0, onSelect() { marks.push(dictation.timeAt()); return show(); } },
      { id: "send", label: "Send minutes", icon: "send", prominent: true, disabled: view.chat ? false : "Open the minutes from a chat", onSelect: send },
    ] : [{ id: "take", label: "Take minutes", icon: "microphone", onSelect: dictation.start }]);
  };
  dictation.subscribe(show);
  cake.view.subscribeCurrent((next) => { view = next; show(); });
  // What an agent can ask this view for. The marks are saved nowhere.
  cake.view.setTools([{
    name: "minutes.read",
    description: "Reads the minutes that are being taken, with the marked moments.",
    inputSchema: { type: "object", additionalProperties: false, properties: { from: { type: "number" } } },
    outputSchema: { type: "object", required: ["text", "marks"], properties: { text: { type: "string" }, marks: { type: "array", items: { type: "number" } } } },
    handler: ({ from = 0 }) => ({ text: dictation.getSnapshot().text, marks: marks.filter((at) => at >= from).map(Math.round) }),
  }]);
  globalThis.widget = { dictation, chat, actions, opened, view: cake.view, setTools: cake.view.setTools };
})()</script>`;
