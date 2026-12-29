/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, mount } from "r-state-tree";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureRouting } from "../../helpers/screen-capture";
import { ScreenCaptureOverlay } from "../../../src/renderer/components/screen-capture-overlay";
import { ScreenCaptureOverlayStore } from "../../../src/renderer/stores/ScreenCaptureOverlayStore";
import { createTestClient } from "./test-client";

afterEach(cleanup);
const snapshot = {
  routing: captureRouting,
  image: "data:image/png;base64,fixture",
  automaticTopInset: 0,
  width: 1200,
  height: 800,
  maxDimension: 1024,
};
async function renderOverlay(
  renderImage: ScreenCaptureOverlayStore["props"]["renderImage"] = async () =>
    "data:image/png;base64,new",
  routing = captureRouting,
  copy = vi.fn<ScreenCaptureOverlayStore["props"]["copy"]>(async () => {}),
) {
  const finishScreenCapture = vi.fn<
    ScreenCaptureOverlayStore["props"]["client"]["finishScreenCapture"]
  >(async () => {});
  const client = createTestClient({});
  const store = mount(
    createStore(ScreenCaptureOverlayStore, {
      client: { screenCaptureState: async () => ({ ...snapshot, routing }), finishScreenCapture },
      speech: {
        client: client.dictation,
        postProcess: client.workspaces.postProcessDictation,
        microphone: {
          open: async () => {
            throw new Error("No microphone in this test");
          },
          devices: async () => [],
        },
      },
      renderImage,
      renderCloseUps: async () => [],
      copy,
    }),
  );
  const view = render(<ScreenCaptureOverlay store={store} />);
  await act(async () => store.initialize());
  return {
    user: userEvent.setup(),
    store,
    finishScreenCapture,
    copy,
    [Symbol.dispose]() {
      view.unmount();
      store[Symbol.dispose]();
    },
  };
}
const comment = () => screen.getByRole("textbox", { name: "Annotation comment" });
function draw(store: ScreenCaptureOverlayStore) {
  // Native pointer capture and touch routing are exercised by the Electron test.
  act(() => {
    store.begin({ x: 100, y: 200 });
    store.move({ x: 250, y: 400 });
    store.end({ x: 400, y: 500 });
  });
}

describe("Screen capture overlay", () => {
  it("retains the capture's initial default and explicit selection across routing updates", async () => {
    using fixture = await renderOverlay();
    const picker = fixture.store.destinationPicker!;
    const other = { kind: "cake-chat" as const, sessionId: "other" };
    act(() => {
      fixture.store.snapshot = {
        ...snapshot,
        routing: {
          ...captureRouting,
          defaultDestination: other,
          cakeChats: [
            { ...captureRouting.cakeChats[0]!, title: "Renamed initial destination" },
            { ...captureRouting.cakeChats[0]!, sessionId: other.sessionId, title: "Other chat" },
          ],
        },
      };
    });
    expect(fixture.store.destinationPicker).toBe(picker);
    expect(picker.destination).toEqual(captureRouting.defaultDestination);
    expect(screen.getByRole("button", { name: "Screenshot destination" }).textContent).toContain(
      "Renamed initial destination",
    );
    await fixture.user.click(screen.getByRole("button", { name: "Screenshot destination" }));
    await fixture.user.click(screen.getByRole("button", { name: "Other chat" }));
    expect(picker.destination).toEqual(other);
    await fixture.user.click(screen.getByRole("button", { name: "Attach full display" }));
    expect(fixture.finishScreenCapture).toHaveBeenCalledWith(
      expect.objectContaining({ destination: other }),
      "yellow",
      expect.anything(),
    );
  });

  it("allows Copy but requires a destination to attach when none are available", async () => {
    using fixture = await renderOverlay(undefined, {
      ...captureRouting,
      projects: [],
      cakeChats: [],
      defaultDestination: undefined,
    });
    expect(
      screen.getByRole("button", { name: "Attach full display" }).hasAttribute("disabled"),
    ).toBe(true);
    await fixture.user.click(screen.getByRole("button", { name: "Copy image and text" }));
    expect(fixture.copy).toHaveBeenCalledOnce();
    expect(fixture.finishScreenCapture).not.toHaveBeenCalled();
    await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
  });

  it.each(["light", "dark"] as const)(
    "picks explicit annotation ink in %s and passes it to copy/export and cancellation",
    async (theme) => {
      const renderImage = vi.fn<ScreenCaptureOverlayStore["props"]["renderImage"]>(
        async () => "data:image/png;base64,color",
      );
      using fixture = await renderOverlay(renderImage, {
        ...captureRouting,
        annotationColor: "pink",
        appearance: { ...captureRouting.appearance, theme },
      });
      const trigger = screen.getByRole("button", { name: "Annotation color" });
      expect(
        trigger.querySelector("[data-annotation-color]")?.getAttribute("data-annotation-color"),
      ).toBe("pink");
      await fixture.user.click(trigger);
      expect(screen.getAllByRole("menuitemradio")).toHaveLength(6);
      expect(screen.getByRole("menuitemradio", { name: "pink" }).getAttribute("aria-checked")).toBe(
        "true",
      );
      await fixture.user.click(screen.getByRole("menuitemradio", { name: "cyan" }));
      expect(screen.queryByRole("menu", { name: "Annotation color" })).toBeNull();
      expect(
        trigger.querySelector("[data-annotation-color]")?.getAttribute("data-annotation-color"),
      ).toBe("cyan");
      await fixture.user.click(screen.getByRole("button", { name: "Copy image and text" }));
      expect(renderImage).toHaveBeenLastCalledWith(
        snapshot.image,
        [],
        undefined,
        snapshot.maxDimension,
        "cyan",
      );
      await fixture.user.click(trigger);
      await fixture.user.keyboard("{Escape}");
      expect(fixture.finishScreenCapture).not.toHaveBeenCalled();
      await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(fixture.finishScreenCapture).toHaveBeenCalledWith(
        undefined,
        "cyan",
        expect.anything(),
      );
    },
  );

  it.each(["Annotate", "Freehand"])(
    "opens the exact shared annotation composer on %s release and exports multiline numbered text",
    async (tool) => {
      const renderImage = vi.fn<ScreenCaptureOverlayStore["props"]["renderImage"]>(
        async () => "data:image/png;base64,drawing",
      );
      using fixture = await renderOverlay(renderImage);
      await fixture.user.click(screen.getByRole("button", { name: tool }));
      draw(fixture.store);
      expect(
        screen
          .getByRole("dialog", { name: "Add annotation" })
          .querySelector('[data-slot="composer-dictation"]'),
      ).not.toBeNull();
      expect(comment().closest('[data-slot="dictation-field"]')).not.toBeNull();
      await fixture.user.type(comment(), "First line{Shift>}{Enter}{/Shift}Second line");
      await fixture.user.click(screen.getByRole("button", { name: "Add annotation" }));
      await fixture.user.click(screen.getByRole("button", { name: "Attach full display" }));
      expect(renderImage.mock.calls[0]![1]).toEqual([
        tool === "Annotate"
          ? {
              kind: "arrow",
              start: { x: 400, y: 500 },
              end: { x: 100, y: 200 },
              label: "First line\nSecond line",
              number: 1,
            }
          : {
              kind: "freehand",
              points: [
                { x: 100, y: 200 },
                { x: 250, y: 400 },
                { x: 400, y: 500 },
              ],
              label: "First line\nSecond line",
              number: 1,
            },
      ]);
      expect(fixture.finishScreenCapture).toHaveBeenCalledWith(
        {
          destination: captureRouting.defaultDestination,
          image: "data:image/png;base64,drawing",
          annotationText: "1. First line\n   Second line",
          lastMark: 1,
        },
        "yellow",
        expect.anything(),
      );
      expect(fixture.store.dictationStore.enabled).toBe(false);
      expect(screen.queryByRole("button", { name: "Mute dictation" })).toBeNull();
    },
  );

  it("retains dictation enablement, microphone and processing preference in the shared composer", async () => {
    using fixture = await renderOverlay(undefined, {
      ...captureRouting,
      dictation: {
        ...captureRouting.dictation,
        enabled: true,
        deviceId: "chosen-mic",
        textProcessingMode: "utility",
      },
    });
    await fixture.user.click(screen.getByRole("button", { name: "Freehand" }));
    draw(fixture.store);
    expect(fixture.store.dictationStore.enabled).toBe(true);
    expect(fixture.store.dictationStore.deviceId).toBe("chosen-mic");
    expect(fixture.store.dictationStore.textProcessingMode).toBe("utility");
    // The annotation composer hosts the shared dictation control. Its mute/retry behavior is
    // covered by the dictation workflow tests; here jsdom has no microphone, so startup fails
    // and may restart on focus at unpredictable times, which makes clicking it racy.
    const dialog = screen.getByRole("dialog", { name: "Add annotation" });
    await waitFor(() =>
      expect(dialog.querySelector('[data-slot="dictation-indicator"]')).not.toBeNull(),
    );
    expect(dialog.querySelector('[data-slot="composer-dictation"]')).not.toBeNull();
  });

  it("keeps numeric identity on editing/cancel, and renumbers on delete and undo", async () => {
    using fixture = await renderOverlay();
    await fixture.user.click(screen.getByRole("button", { name: "Annotate" }));
    draw(fixture.store);
    await fixture.user.type(comment(), "First{Enter}");
    draw(fixture.store);
    await fixture.user.type(comment(), "Second{Enter}");
    act(() => fixture.store.editLabel(0));
    expect(screen.getByText("First")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Edit annotation" }));
    const edit = () => screen.getByRole("textbox", { name: "Edit annotation comment" });
    await fixture.user.clear(edit());
    await fixture.user.type(edit(), "Discard change{Escape}");
    await fixture.user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.getByText("First")).toBeDefined();
    expect(fixture.finishScreenCapture).not.toHaveBeenCalled();
    await fixture.user.click(screen.getByRole("button", { name: "Edit annotation" }));
    expect((edit() as HTMLTextAreaElement).value).toBe("First");
    await fixture.user.clear(edit());
    await fixture.user.type(edit(), "Edited{Enter}");
    act(() => fixture.store.editLabel(1));
    await fixture.user.click(screen.getByRole("button", { name: "Delete annotation" }));
    draw(fixture.store);
    await fixture.user.type(comment(), "Third{Enter}");
    await fixture.user.click(screen.getByRole("button", { name: "Undo drawing" }));
    await fixture.user.click(screen.getByRole("button", { name: "Attach full display" }));
    expect(fixture.finishScreenCapture).toHaveBeenCalledWith(
      expect.objectContaining({ annotationText: "1. Edited" }),
      "yellow",
      expect.anything(),
    );
  });

  it("discards a new unfinished drawing on Escape but not the capture or saved annotations", async () => {
    using fixture = await renderOverlay();
    await fixture.user.click(screen.getByRole("button", { name: "Freehand" }));
    draw(fixture.store);
    await fixture.user.type(comment(), "Keep{Enter}");
    draw(fixture.store);
    await fixture.user.type(comment(), "Discard{Escape}");
    await fixture.user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("textbox", { name: "Annotation comment" })).toBeNull();
    expect(fixture.store.drawings.map((drawing) => drawing.label)).toEqual(["Keep"]);
    expect(fixture.finishScreenCapture).not.toHaveBeenCalled();
    await fixture.user.keyboard("{Escape}");
    expect(fixture.finishScreenCapture).toHaveBeenCalledWith(
      undefined,
      "yellow",
      expect.anything(),
    );
  });

  it.each([
    "Crop",
    "Freehand",
    "Undo drawing",
    "Cancel",
    "Attach full display",
    "Copy image and text",
  ])("protects the draft and geometry before %s can run", async (action) => {
    using fixture = await renderOverlay();
    await fixture.user.click(screen.getByRole("button", { name: "Annotate" }));
    draw(fixture.store);
    await fixture.user.type(comment(), "  Preserve this{Shift>}{Enter}{/Shift}exact note  ");
    const drawings = JSON.parse(JSON.stringify(fixture.store.drawings));
    await fixture.user.click(screen.getByRole("button", { name: action }));
    expect(screen.getByRole("alertdialog")).toBeDefined();
    expect(fixture.store.mode).toBe("annotate");
    expect(fixture.store.editingIndex).toBe(0);
    expect(fixture.store.drawings).toEqual(drawings);
    expect(fixture.finishScreenCapture).not.toHaveBeenCalled();
    expect(fixture.copy).not.toHaveBeenCalled();
    await fixture.user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(comment()).toHaveProperty("value", "  Preserve this\nexact note  ");
    expect(document.activeElement).toBe(comment());
    expect(fixture.store.drawings).toEqual(drawings);
  });

  it("copies image plus numbered text after explicit submission and reports clipboard failure without closing", async () => {
    const copy = vi
      .fn<ScreenCaptureOverlayStore["props"]["copy"]>(async () => {})
      .mockRejectedValueOnce(new Error("Clipboard cannot write both formats"));
    using fixture = await renderOverlay(undefined, undefined, copy);
    await fixture.user.click(screen.getByRole("button", { name: "Annotate" }));
    draw(fixture.store);
    await fixture.user.type(comment(), "Still editing");
    await fixture.user.click(screen.getByRole("button", { name: "Copy image and text" }));
    expect(copy).not.toHaveBeenCalled();
    await fixture.user.click(screen.getByRole("button", { name: "Submit" }));
    await fixture.user.click(screen.getByRole("button", { name: "Copy image and text" }));
    expect(await screen.findByText("Clipboard cannot write both formats")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Copy image and text" }));
    expect(copy).toHaveBeenLastCalledWith("data:image/png;base64,new", "1. Still editing");
    expect(fixture.finishScreenCapture).not.toHaveBeenCalled();
  });

  it("cancels during flattening and never delivers the late render", async () => {
    let complete!: (value: string) => void;
    const pending = new Promise<string>((resolve) => {
      complete = resolve;
    });
    using fixture = await renderOverlay(async () => pending);
    await fixture.user.click(screen.getByRole("button", { name: "Attach full display" }));
    await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => complete("data:image/png;base64,late"));
    expect(fixture.finishScreenCapture).toHaveBeenCalledExactlyOnceWith(
      undefined,
      "yellow",
      expect.anything(),
    );
  });

  it("previews on Enter down, ignores repeats, cancels safely and captures once on release", async () => {
    const renderImage = vi.fn<ScreenCaptureOverlayStore["props"]["renderImage"]>(
      async () => "data:image/png;base64,held",
    );
    using fixture = await renderOverlay(renderImage);
    await fixture.user.keyboard("{Enter>}");
    expect(screen.getByRole("group", { name: "Capture bounds" })).toBeDefined();
    expect(renderImage).not.toHaveBeenCalled();
    await fixture.user.keyboard("{Escape}{/Enter}");
    expect(renderImage).not.toHaveBeenCalled();
    expect(fixture.finishScreenCapture).not.toHaveBeenCalled();
    await fixture.user.keyboard("{Enter>}");
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true })));
    expect(renderImage).not.toHaveBeenCalled();
    await fixture.user.keyboard("{/Enter}");
    await waitFor(() => expect(fixture.finishScreenCapture).toHaveBeenCalledOnce());
    expect(renderImage).toHaveBeenCalledExactlyOnceWith(
      snapshot.image,
      [],
      { x: 0, y: 0, width: 1200, height: 800 },
      snapshot.maxDimension,
      "yellow",
    );
    await fixture.user.keyboard("{/Enter}");
    expect(fixture.finishScreenCapture).toHaveBeenCalledOnce();
  });

  it("uses the same menu-bar-safe bounds for Enter preview, raster export and annotation filtering", async () => {
    const renderImage = vi.fn<ScreenCaptureOverlayStore["props"]["renderImage"]>(
      async () => "data:image/png;base64,safe",
    );
    using fixture = await renderOverlay(renderImage);
    act(() => {
      fixture.store.snapshot = { ...fixture.store.snapshot!, automaticTopInset: 74 };
      fixture.store.drawings.push(
        { kind: "arrow", start: { x: 400, y: 20 }, end: { x: 500, y: 30 }, label: "Menu only" },
        {
          kind: "arrow",
          start: { x: 400, y: 120 },
          end: { x: 500, y: 200 },
          label: "Window title",
        },
      );
    });
    await fixture.user.keyboard("{Enter>}");
    expect(fixture.store.capturePreview).toEqual({ x: 100, y: 74, width: 700, height: 426 });
    await fixture.user.keyboard("{/Enter}");
    await waitFor(() => expect(fixture.finishScreenCapture).toHaveBeenCalledOnce());
    expect(renderImage).toHaveBeenCalledWith(
      snapshot.image,
      fixture.store.drawings.map((drawing, index) => ({ ...drawing, number: index + 1 })),
      { x: 100, y: 74, width: 700, height: 426 },
      1024,
      "yellow",
    );
    expect(fixture.finishScreenCapture).toHaveBeenCalledWith(
      expect.objectContaining({ annotationText: "2. Window title" }),
      "yellow",
      expect.anything(),
    );
    expect(fixture.store.drawings[1]!.kind === "arrow" && fixture.store.drawings[1]!.start.y).toBe(
      120,
    );
  });

  it("disables only automatic selection when menu-bar geometry is unavailable", async () => {
    const renderImage = vi.fn<ScreenCaptureOverlayStore["props"]["renderImage"]>(
      async () => "data:image/png;base64,manual",
    );
    using fixture = await renderOverlay(renderImage);
    act(() => {
      fixture.store.snapshot = { ...fixture.store.snapshot!, automaticTopInset: null };
    });
    await fixture.user.keyboard("{Enter}");
    expect(fixture.store.capturePreview).toBeUndefined();
    expect(renderImage).not.toHaveBeenCalled();
    expect(await screen.findByText(/Menu-bar geometry is unavailable/)).toBeDefined();
    act(() => {
      fixture.store.begin({ x: 0, y: 0 });
      fixture.store.end({ x: 400, y: 200 });
    });
    await waitFor(() => expect(renderImage).toHaveBeenCalledOnce());
    expect(renderImage.mock.calls[0]![2]).toEqual({ x: 0, y: 0, width: 400, height: 200 });
  });

  it("recovers after a render error", async () => {
    const renderImage = vi
      .fn<ScreenCaptureOverlayStore["props"]["renderImage"]>()
      .mockRejectedValueOnce(new Error("Cannot render image"))
      .mockResolvedValueOnce("data:image/png;base64,retry");
    using fixture = await renderOverlay(renderImage);
    await fixture.user.click(screen.getByRole("button", { name: "Attach full display" }));
    expect(await screen.findByText("Cannot render image")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Attach full display" }));
    expect(fixture.finishScreenCapture).toHaveBeenCalledWith(
      {
        destination: captureRouting.defaultDestination,
        image: "data:image/png;base64,retry",
        annotationText: "",
      },
      "yellow",
      expect.anything(),
    );
  });
});
