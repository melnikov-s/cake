/** @vitest-environment jsdom */
import { act, screen, waitFor, within } from "@testing-library/react";
import { toSnapshot, type StoreSnapshot } from "r-state-tree";
import { describe, expect, it, vi } from "vitest";
import { ClientError, type Client } from "../../../src/renderer/client/Client";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { installedDictationState } from "../../helpers/dictation";
import { circle, spoken, spokenCapture } from "./fixtures/spoken-capture";
import { installCaptureDom, renderCapture } from "./screen-capture-workflow-fixture";

installCaptureDom();

type Fixture = ReturnType<typeof renderCapture>;
const capture = (
  talk: ReturnType<typeof spokenCapture>,
  postProcess?: Client["workspaces"]["postProcessDictation"],
) => renderCapture(undefined, false, { ...talk.speech, postProcess });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const review = () => screen.getByRole("region", { name: "Spoken notes" });
const reviewed = () => waitFor(() => expect(review().getAttribute("aria-busy")).toBe("false"));
const lines = () =>
  within(review())
    .getAllByRole("listitem")
    .map((line) => line.textContent?.replace(/\s+/g, " ").trim());
const draft = (fixture: Fixture, id = "alpha") =>
  fixture.root.sessionRegistry.findSession(id)!.conversationSessionStore.composerStore.draftStore;
/** Image names are random. */
const sent = (fixture: Fixture, id?: string) => {
  const store = draft(fixture, id);
  const names: string[] = [];
  return store.text.replace(/\b[0-9a-z]{3}(?=(?:-close-up)?\.png)/g, (name) => {
    if (!names.includes(name)) names.push(name);
    return `image${names.indexOf(name) + 1}`;
  });
};
const images = (fixture: Fixture, id?: string) =>
  draft(fixture, id).attachments.map((attachment) =>
    "name" in attachment ? attachment.name.replace(/^[0-9a-z]{3}/, "") : attachment.kind,
  );

async function open(fixture: Fixture) {
  act(() => void fixture.capture.capture());
  await screen.findByRole("toolbar", { name: "Screen capture tools" });
}
async function record(fixture: Fixture) {
  await fixture.user.click(button("Talk & Draw"));
}
const closed = (fixture: Fixture) => waitFor(() => expect(fixture.capture.busy).toBe(false));

describe("Talking while drawing on a screenshot", () => {
  it("opens the shortcut capture with a live microphone and a timed freehand pen, only for this shot", async () => {
    const talk = spokenCapture([spoken("Over here.", 0)]);
    using fixture = capture(talk);
    act(() => void fixture.capture.capture(true));
    await screen.findByRole("button", { name: "Stop" });
    expect(talk.listening).toBe(true);
    expect(button("Freehand").getAttribute("aria-pressed")).toBe("true");
    await talk.wait(300);
    await talk.stroke(fixture.overlayStore, ...circle(400, 200));
    expect(fixture.overlayStore.drawings[0]).toMatchObject({
      kind: "freehand",
      drawn: { start: 300 },
    });
    await fixture.user.click(button("Stop"));
    await reviewed();
    await fixture.user.click(button("Attach"));
    await closed(fixture);
    expect(images(fixture)).toEqual([".png", "-close-up.png"]);
    await open(fixture);
    expect(talk.listening).toBe(false);
    expect(button("Crop").getAttribute("aria-pressed")).toBe("true");
    expect(button("Talk & Draw")).toBeDefined();
  });

  it("keeps the screenshot editable when the shortcut can't open the microphone", async () => {
    using fixture = renderCapture(undefined, false, {
      dictation: spokenCapture([]).speech.dictation,
    });
    act(() => void fixture.capture.capture(true));
    expect(await screen.findByText(/microphone could not start/)).toBeDefined();
    expect(button("Talk & Draw")).toBeDefined();
    await fixture.user.click(button("Attach full display"));
    await closed(fixture);
    expect(images(fixture)).toEqual([".png"]);
  });

  it("keeps times in review but sends only the mark numbers among the spoken words", async () => {
    const talk = spokenCapture([
      [
        ...spoken("Okay, these buttons should move down here.", 2_000),
        // A silence of more than nine seconds, in which nothing is said or drawn.
        ...spoken("And this one we don't need anymore.", 14_000),
      ],
    ]);
    using fixture = capture(talk);
    await open(fixture);
    await record(fixture);
    expect(fixture.overlayStore.mode).toBe("freehand");
    await talk.wait(3_100);
    await talk.stroke(fixture.overlayStore, ...circle(1100, 60)); // after "buttons"
    expect(screen.queryByRole("textbox", { name: "Annotation comment" })).toBeNull();
    await talk.wait(1_500);
    // An arrow made of a line and its head, over the last word.
    await talk.stroke(fixture.overlayStore, { x: 900, y: 100 }, { x: 600, y: 400 });
    await talk.stroke(
      fixture.overlayStore,
      { x: 640, y: 390 },
      { x: 600, y: 400 },
      { x: 605, y: 360 },
    );
    await talk.wait(10_300);
    await talk.stroke(fixture.overlayStore, { x: 60, y: 700 }, { x: 160, y: 780 });
    await talk.stroke(fixture.overlayStore, { x: 160, y: 700 }, { x: 60, y: 780 });
    await talk.wait(2_500);
    await fixture.user.click(button("Stop"));
    await reviewed();
    expect(talk.listening).toBe(false);
    expect(lines()).toEqual([
      "0:02Okay, these buttons 1 should move down here. 2",
      "0:14And this one 3 we don't need anymore.",
    ]);
    expect(draft(fixture).attachments).toEqual([]);

    await fixture.user.click(button("Attach"));
    await closed(fixture);
    expect(sent(fixture)).toBe(
      [
        "Existing draft",
        "",
        "image1.png",
        "Okay, these buttons [1] should move down here [2].",
        "And this one [3] we don't need anymore.",
        "Next image: image1-close-up.png, a close-up of marks 1, 2 and 3.",
      ].join("\n"),
    );
    expect(images(fixture)).toEqual([".png", "-close-up.png"]);
    await fixture.user.click(button("Send"));
    await waitFor(() => expect(fixture.prompt).toHaveBeenCalledOnce());
    const message = fixture.prompt.mock.calls[0]![0];
    expect(message.text).toContain("these buttons [1] should");
    expect(message.attachments?.map((attachment) => Object.keys(attachment).sort())).toEqual([
      ["data", "kind", "mimeType", "name"],
      ["data", "kind", "mimeType", "name"],
    ]);
  });

  it("leaves interruptions out of one take, its marks, and the audio sent for recognition", async () => {
    const words = spoken("Make this wider and that one red.", 0);
    const talk = spokenCapture([words]);
    const microphone = vi.spyOn(talk.speech.microphone, "open");
    using fixture = capture(talk);
    await open(fixture);
    const store = fixture.overlayStore;
    await record(fixture);
    await talk.wait(700);
    await talk.stroke(store, ...circle(200, 200));
    await fixture.user.click(button("Pause"));
    expect(talk.listening).toBe(false);
    expect(screen.getByText("Paused")).toBeDefined();
    expect(screen.queryByRole("region", { name: "Spoken notes" })).toBeNull();
    expect(button("Freehand").hasAttribute("disabled")).toBe(true);
    expect(button("Undo drawing").hasAttribute("disabled")).toBe(true);
    expect(screen.getByLabelText("Drag to draw freehand").getAttribute("aria-disabled")).toBe(
      "true",
    );

    // Longer than the whole recording limit. Even a queued callback from the old
    // microphone, delivered either side of Resume, must not add samples.
    const [lateAudio, , , disconnected] = microphone.mock.calls[0]!;
    await talk.wait(11 * 60_000);
    await talk.stroke(store, ...circle(500, 400));
    act(() => lateAudio(new Float32Array(1_600).fill(1)));
    expect(store.recording.elapsedMs).toBe(800);
    expect(store.recording.level).toBe(0);
    expect(store.drawings).toHaveLength(1);
    await fixture.user.click(button("Resume"));
    expect(talk.listening).toBe(true);
    act(() => {
      lateAudio(new Float32Array(1_600).fill(1));
      disconnected();
    });
    await talk.wait(1_100);
    await talk.stroke(store, ...circle(900, 600));
    await fixture.user.click(button("Pause"));
    await talk.wait(30_000);
    expect(store.recording.elapsedMs).toBe(2_000);
    await fixture.user.click(button("Resume"));
    await talk.wait(1_000);
    await fixture.user.click(button("Stop"));
    await reviewed();
    expect(store.recording.elapsedMs).toBe(3_000);
    expect(store.recording.words).toEqual(words);
    expect(lines()).toEqual(["0:00Make this 1 wider and that 2 one red."]);
    const batches = talk.transcribe.mock.calls.map(([audio]) => audio);
    expect(new Set(batches.map((audio) => audio.utteranceId)).size).toBe(1);
    expect(batches.filter((audio) => audio.final)).toHaveLength(1);
    expect(batches.reduce((bytes, audio) => bytes + atob(audio.pcm).length, 0)).toBe(
      3 * 16_000 * 4,
    );

    await fixture.user.click(button("Attach"));
    await closed(fixture);
    expect(sent(fixture)).toContain("Make this [1] wider and that [2] one red.");
  });

  it("stops from Pause with the pending stroke and even the last partial batch of speech", async () => {
    const talk = spokenCapture([spoken("Here.", 0)]);
    using fixture = capture(talk);
    await open(fixture);
    await record(fixture);
    const store = fixture.overlayStore;
    await talk.wait(400);
    act(() => {
      store.begin({ x: 100, y: 100 });
      store.move({ x: 300, y: 300 });
    });
    await talk.wait(100);
    await fixture.user.click(button("Pause"));
    await talk.wait(20_000);
    act(() => store.end({ x: 600, y: 600 }));
    await fixture.user.click(button("Stop"));
    await reviewed();
    expect(talk.listening).toBe(false);
    expect(store.recording.elapsedMs).toBe(500);
    expect(store.marks[0]?.drawn).toEqual({ start: 400, end: 500 });
    expect(lines()).toEqual(["0:00Here. 1"]);
    expect(draft(fixture).attachments).toEqual([]);
  });

  it("keeps the paused take available when the microphone cannot reopen", async () => {
    const talk = spokenCapture([spoken("Keep this.", 0)]);
    const microphone = vi.spyOn(talk.speech.microphone, "open");
    using fixture = capture(talk);
    await open(fixture);
    await record(fixture);
    await talk.wait(900);
    await fixture.user.click(button("Pause"));
    microphone.mockRejectedValueOnce(new Error("Device unavailable"));
    await fixture.user.click(button("Resume"));
    expect(screen.getByText(/Device unavailable/)).toBeDefined();
    expect(talk.listening).toBe(false);
    await fixture.user.click(button("Resume"));
    await talk.wait(500);
    await fixture.user.click(button("Stop"));
    await reviewed();
    expect(lines()).toEqual(["0:00Keep this."]);
  });

  it("keeps every word when somebody talks on without a pause while the engine is busy", async () => {
    const sentence = Array.from({ length: 60 }, (_, index) => `word${index}`).join(" ");
    const talk = spokenCapture([spoken(sentence, 0)]);
    const engine = Promise.withResolvers<void>();
    talk.transcribe.mockImplementationOnce(async (input) => {
      await engine.promise;
      return talk.recognize(input);
    });
    using fixture = capture(talk);
    await open(fixture);
    await record(fixture);
    await talk.wait(24_500);
    engine.resolve();
    await fixture.user.click(button("Stop"));
    await reviewed();
    expect(lines()).toEqual([`0:00${sentence}`]);
    const seconds = talk.transcribe.mock.calls.map(([{ pcm }]) => atob(pcm).length / 4 / 16_000);
    // The engine refuses more than ten seconds at once.
    expect(Math.max(...seconds)).toBeLessThanOrEqual(10);
  });

  it("puts a mark drawn before anyone speaks with the words that follow it", async () => {
    const talk = spokenCapture([spoken("This title is too long.", 2_500)]);
    using fixture = capture(talk);
    await open(fixture);
    await record(fixture);
    await talk.wait(1_000);
    await talk.stroke(fixture.overlayStore, ...circle(600, 400));
    await talk.wait(4_000);
    await fixture.user.click(button("Stop"));
    await reviewed();
    expect(lines()).toEqual(["0:011 This title is too long."]);
  });

  it("moves a mark to other words and deletes one before anything is sent", async () => {
    const talk = spokenCapture([spoken("Make this wider and that one red.", 1_000)]);
    using fixture = capture(talk);
    await open(fixture);
    await record(fixture);
    await talk.wait(1_300);
    await talk.stroke(fixture.overlayStore, ...circle(200, 200));
    await talk.wait(700);
    await talk.stroke(fixture.overlayStore, ...circle(600, 400));
    await talk.wait(600);
    await talk.stroke(fixture.overlayStore, ...circle(1000, 600));
    await talk.wait(2_000);
    await fixture.user.click(button("Stop"));
    await reviewed();
    expect(lines()).toEqual(["0:01Make 1 this wider 2 and that 3 one red."]);

    await fixture.user.click(button("Mark 1"));
    await fixture.user.click(button("Move mark 1 to “this”"));
    expect(lines()).toEqual(["0:01Make this 1 wider 2 and that 3 one red."]);
    await fixture.user.click(button("Mark 3"));
    await fixture.user.keyboard("{ArrowRight}");
    expect(lines()).toEqual(["0:01Make this 1 wider 2 and that one 3 red."]);
    await fixture.user.keyboard("{ArrowLeft}{ArrowRight}");
    expect(lines()).toEqual(["0:01Make this 1 wider 2 and that one 3 red."]);
    await fixture.user.click(button("Mark 2"));
    await fixture.user.click(button("Delete mark"));
    expect(lines()).toEqual(["0:01Make this 1 wider and that one 2 red."]);
    expect(fixture.overlayStore.drawings).toHaveLength(2);

    await fixture.user.click(button("Attach"));
    await closed(fixture);
    // The place changed. When it was drawn did not.
    expect(sent(fixture)).toContain("Make this [1] wider and that one [2] red.");
  });

  it("takes a mark out of the words again with Undo while recording", async () => {
    const talk = spokenCapture([spoken("Look at this and at that.", 500)]);
    using fixture = capture(talk);
    await open(fixture);
    await record(fixture);
    await talk.wait(1_500);
    await talk.stroke(fixture.overlayStore, ...circle(200, 200));
    await talk.wait(300);
    await talk.stroke(fixture.overlayStore, ...circle(700, 500));
    await fixture.user.click(button("Undo drawing"));
    await talk.wait(2_000);
    expect(fixture.overlayStore.recording.active).toBe(true);
    await fixture.user.click(button("Stop"));
    await reviewed();
    expect(lines()).toEqual(["0:00Look at this 1 and at that."]);
  });

  it("keeps marks beside their words when clean-up rewrites the sentence", async () => {
    const talk = spokenCapture([spoken("um these uh buttons should should move there", 0)]);
    const postProcess = vi.fn(async () => "These buttons should move there.");
    using fixture = capture(talk, postProcess);
    act(() => {
      fixture.root.dictationStore.textProcessingMode = "utility";
    });
    await open(fixture);
    // A message that is cleaned up when sent leaves the notes as they were heard.
    act(() => {
      fixture.overlayStore.dictationStore.textProcessingMode = "utility";
    });
    await record(fixture);
    await talk.wait(1_600);
    await talk.stroke(fixture.overlayStore, ...circle(1100, 60)); // after "buttons"
    await talk.wait(1_400);
    await talk.stroke(fixture.overlayStore, ...circle(100, 700)); // after "there"
    await talk.wait(500);
    await fixture.user.click(button("Stop"));
    await reviewed();
    expect(postProcess).toHaveBeenCalledOnce();
    expect(lines()).toEqual(["0:00These buttons 1 should move there. 2"]);
  });

  it("keeps what was said when recognition fails, and does not send it unseen", async () => {
    const talk = spokenCapture([spoken("This must go.", 500)]);
    talk.transcribe.mockRejectedValue(
      new ClientError("unexpected", "dictation.transcribe", "The speech engine failed.", "x"),
    );
    using fixture = capture(talk);
    await open(fixture);
    await record(fixture);
    await talk.wait(1_000);
    await talk.stroke(fixture.overlayStore, ...circle(300, 300));
    await talk.wait(1_500);
    expect(fixture.overlayStore.recording.active).toBe(true);
    await fixture.user.click(button("Attach & next"));
    expect(
      (
        await within(await screen.findByRole("region", { name: "Spoken notes" })).findByRole(
          "alert",
        )
      ).textContent,
    ).toContain("Some words are missing");
    expect(draft(fixture).attachments).toEqual([]);
    talk.transcribe.mockImplementation(talk.recognize);
    await fixture.user.click(button("Try again"));
    await waitFor(() => expect(lines()).toEqual(["0:00This 1 must go."]));
    await fixture.user.click(button("Attach"));
    await closed(fixture);
    expect(sent(fixture)).toContain("This [1] must go.");
  });

  it("drops the words of people who are no longer allowed while it records", async () => {
    const talk = spokenCapture([
      [...spoken("Peter is here.", 500), ...spoken("Move this.", 3_000)],
    ]);
    const { dictation } = talk.speech;
    dictation.transcribe.mockImplementation(async (audio) => {
      const heard = await talk.recognize(audio);
      if (!audio.voiceIds) return heard;
      const words = heard.words!.filter(({ text }) => !"Peter is here.".includes(text));
      return { text: words.map(({ text }) => text).join(" "), words };
    });
    const prepareSpeaker = vi.fn(async () => ({ reused: false }));
    using fixture = renderCapture(undefined, false, {
      ...talk.speech,
      dictation: { ...dictation, prepareSpeaker },
    });
    await open(fixture);
    await record(fixture);
    await talk.wait(2_500);
    expect(prepareSpeaker).not.toHaveBeenCalled();
    act(() => fixture.overlayStore.dictationStore.props.preferences.setDictationVoiceIds(["me"]));
    await talk.wait(2_500);
    await fixture.user.click(button("Stop"));
    await reviewed();
    expect(lines()).toEqual(["0:03Move this."]);
    expect(prepareSpeaker).toHaveBeenCalledOnce();
  });

  it("still sends the marks and the words when the engine gives no word times", async () => {
    const talk = spokenCapture([spoken("Move this down.", 0)]);
    talk.transcribe.mockResolvedValue({ text: "Move this down." });
    using fixture = capture(talk);
    await open(fixture);
    await record(fixture);
    await talk.wait(1_000);
    await talk.stroke(fixture.overlayStore, ...circle(300, 300));
    await talk.wait(1_000);
    await fixture.user.click(button("Stop"));
    await reviewed();
    await fixture.user.click(button("Attach"));
    await closed(fixture);
    expect(sent(fixture)).toContain("Move this down.\nMarks: [1]");
  });

  it("says why it can't record and leaves notes per mark as they are", async () => {
    const talk = spokenCapture([]);
    using fixture = capture(talk);
    await open(fixture);
    act(() => {
      fixture.overlayStore.dictationStore.state = { ...installedDictationState, status: "missing" };
    });
    await record(fixture);
    expect(screen.getByText(/Install speech recognition/)).toBeDefined();
    expect(talk.listening).toBe(false);
    act(() => {
      fixture.overlayStore.begin({ x: 100, y: 100 });
      fixture.overlayStore.end({ x: 300, y: 300 });
    });
    await fixture.user.type(
      screen.getByRole("textbox", { name: "Annotation comment" }),
      "Typed note{Enter}",
    );
    await fixture.user.click(button("Attach full display"));
    await closed(fixture);
    expect(sent(fixture)).toBe("Existing draft\n\nimage1.png\n1. Typed note");
    expect(images(fixture)).toEqual([".png"]);
  });

  it("stops with everything so far when the microphone goes away, and can go on after that", async () => {
    const talk = spokenCapture([spoken("First part.", 0), spoken("Second part.", 0)]);
    using fixture = capture(talk);
    await open(fixture);
    await record(fixture);
    await talk.wait(400);
    await talk.stroke(fixture.overlayStore, ...circle(300, 300));
    await talk.wait(1_300);
    await talk.unplug();
    await reviewed();
    expect(review().textContent).toContain("The microphone was disconnected");
    await fixture.user.click(button("Record more"));
    await talk.wait(500);
    await talk.stroke(fixture.overlayStore, ...circle(900, 600));
    await talk.wait(1_000);
    await fixture.user.click(button("Stop"));
    await reviewed();
    expect(lines()).toEqual(["0:00First 1 part.", "0:01Second 2 part."]);
  });

  it("asks before it throws a recording away", async () => {
    const talk = spokenCapture([spoken("Keep this.", 0)]);
    using fixture = capture(talk);
    await open(fixture);
    await record(fixture);
    await talk.wait(1_500);
    await fixture.user.keyboard("{Escape}");
    await reviewed();
    await fixture.user.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog", { name: "Discard this recording?" })).toBeDefined();
    await fixture.user.click(button("Keep"));
    expect(lines()).toEqual(["0:00Keep this."]);
    await fixture.user.click(button("Cancel"));
    await fixture.user.click(button("Discard"));
    await closed(fixture);
    expect(draft(fixture).text).toBe("Existing draft");
  });
});

describe("Mark numbers across the screenshots of one message", () => {
  /** A screenshot with one mark per note, attached on its own unless `next`. */
  async function notes(fixture: Fixture, texts: string[], next = false) {
    await open(fixture);
    await fixture.user.click(button("Freehand"));
    for (const [index, text] of texts.entries()) {
      act(() => {
        fixture.overlayStore.begin({ x: 100 + index * 200, y: 100 });
        fixture.overlayStore.end({ x: 200 + index * 200, y: 300 });
      });
      await fixture.user.type(
        screen.getByRole("textbox", { name: "Annotation comment" }),
        `${text}{Enter}`,
      );
    }
    if (next) {
      await fixture.user.click(button("Screenshot destination"));
      await fixture.user.click(button("Attach & next"));
    } else await fixture.user.click(button("Attach full display"));
    await closed(fixture);
  }
  const started = vi.fn<Client["electron"]["startScreenCapture"]>(async () => ({
    annotationColor: "yellow",
  }));
  const shown = (fixture: Fixture) =>
    fixture.overlayStore.numberedDrawings.map(({ number }) => number);

  it("goes straight to the next screenshot, which records at once and keeps its own words", async () => {
    const talk = spokenCapture([
      spoken("This is wrong here.", 0),
      spoken("And here it is right.", 0),
    ]);
    using fixture = capture(talk);
    await open(fixture);
    await record(fixture);
    await talk.wait(900);
    await talk.stroke(fixture.overlayStore, ...circle(300, 300));
    await talk.wait(1_000);
    await fixture.user.click(button("Attach & next"));
    await closed(fixture);
    expect(talk.listening).toBe(false);

    await open(fixture);
    await waitFor(() => expect(talk.listening).toBe(true));
    await talk.wait(700);
    await talk.stroke(fixture.overlayStore, ...circle(900, 600));
    expect(shown(fixture)).toEqual([2]);
    await talk.wait(1_500);
    await fixture.user.click(button("Stop"));
    await reviewed();
    await fixture.user.click(button("Attach"));
    await closed(fixture);
    expect(sent(fixture)).toBe(
      [
        "Existing draft",
        "",
        "image1.png",
        "This is [1] wrong here.",
        "Next image: image1-close-up.png, a close-up of mark 1.",
        "",
        "image2.png",
        "And here [2] it is right.",
        "Next image: image2-close-up.png, a close-up of mark 2.",
      ].join("\n"),
    );
    expect(images(fixture)).toEqual([".png", "-close-up.png", ".png", "-close-up.png"]);
  });

  it("continues with both ways of attaching, and starts at 1 in a new message", async () => {
    using fixture = renderCapture();
    await notes(fixture, ["one", "two"], true);
    await notes(fixture, ["three"]);
    await notes(fixture, ["four"]);
    expect(sent(fixture)).toBe(
      "Existing draft\n\nimage1.png\n1. one\n2. two\n\nimage2.png\n3. three\n\nimage3.png\n4. four",
    );
    await fixture.user.click(button("Send"));
    await waitFor(() => expect(fixture.prompt).toHaveBeenCalledOnce());
    await waitFor(() => expect(draft(fixture).attachments).toEqual([]));
    await notes(fixture, ["fresh"]);
    expect(sent(fixture)).toBe("image1.png\n1. fresh");
  });

  it("counts the marks in a saved draft that this window has not opened again", async () => {
    let saved: StoreSnapshot;
    {
      using fixture = renderCapture();
      await notes(fixture, ["one", "two"]);
      saved = toSnapshot(fixture.root)!;
    }
    using restored = createRendererStoreFixture({
      snapshot: saved,
      projects: [projectRecord({ path: "/project", name: "Project" })],
      sessions: [
        sessionSummary({ sessionId: "alpha", title: "Session A", projectPath: "/project" }),
      ],
      client: { electron: { startScreenCapture: started } },
    });
    expect(restored.root.sessionRegistry.peekSession("alpha")).toBeUndefined();
    await restored.root.screenCaptureStore.capture();
    expect(started.mock.lastCall?.[0].nextMarks).toEqual({ alpha: 3 });
  });

  it("follows the draft of the destination that is chosen while drawing", async () => {
    using fixture = renderCapture();
    await notes(fixture, ["one", "two"]);
    await open(fixture);
    act(() => {
      fixture.overlayStore.toggleAutoOpenNote();
      fixture.overlayStore.setMode("freehand");
      fixture.overlayStore.begin({ x: 100, y: 100 });
      fixture.overlayStore.end({ x: 200, y: 300 });
    });
    expect(shown(fixture)).toEqual([3]);
    await fixture.user.click(button("Screenshot destination"));
    await fixture.user.click(button(/^Session B /));
    expect(shown(fixture)).toEqual([1]);
    await fixture.user.click(button("Attach full display"));
    await closed(fixture);
    expect(sent(fixture, "beta")).toBe("image1.png\n1. (No text)");
    expect(sent(fixture)).toBe("Existing draft\n\nimage1.png\n1. one\n2. two");
  });

  it("never changes or reuses a number in the draft when a screenshot is removed", async () => {
    const talk = spokenCapture([spoken("Look here.", 0), spoken("And here.", 0)]);
    using fixture = capture(talk);
    for (const next of [true, false]) {
      await open(fixture);
      if (next) await record(fixture);
      await talk.wait(300);
      await talk.stroke(fixture.overlayStore, ...circle(300, 300));
      await talk.wait(1_000);
      if (next) await fixture.user.click(button("Attach & next"));
      else {
        await fixture.user.click(button("Stop"));
        await reviewed();
        await fixture.user.click(button("Attach"));
      }
      await closed(fixture);
    }
    const store = draft(fixture);
    const text = store.text;
    act(() => store.removeAttachment(0));
    // The first screenshot took its close-up with it. The second one still says 2.
    expect(images(fixture)).toEqual([".png", "-close-up.png"]);
    expect(store.text).toBe(text);
    act(() => store.setText(""));
    await notes(fixture, ["third"]);
    expect(sent(fixture)).toBe("image1.png\n3. third");
  });
});
