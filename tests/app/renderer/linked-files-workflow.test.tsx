/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PreparedFileLocation } from "../../../src/contracts/filesystem/file-location";
import type { Client } from "../../../src/renderer/client/Client";
import { editorSessionId, renderEmbeddedEditor } from "./embedded-editor-workflow-fixture";

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: query === "(prefers-reduced-motion: reduce)",
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const token = "a".repeat(64);
const path = "/Users/me/Downloads/report.pdf";
const document: PreparedFileLocation = {
  viewer: "external",
  path,
  token,
  folder: false,
  byteSize: 2_097_152,
};
const sound: PreparedFileLocation = {
  viewer: "media",
  path: "/Users/me/Downloads/before.wav",
  token,
  mediaType: "audio",
  byteSize: 2_097_152,
};

/** A chat with one link to the file, on the computer that has it or on another device. */
function chat(prepared: PreparedFileLocation, device: "mac" | "iPad") {
  const linkedFiles = {
    local: device === "mac",
    address: (id: string) => `/linked-files/${id}`,
    open: vi.fn<Client["linkedFiles"]["open"]>(async () => "app"),
    showInFinder: vi.fn<Client["linkedFiles"]["showInFinder"]>(async () => undefined),
    download: vi.fn<Client["linkedFiles"]["download"]>(async () => undefined),
  };
  const fixture = renderEmbeddedEditor(
    { filesystem: { prepareFileLocation: async () => prepared }, linkedFiles },
    {
      editorAvailable: device === "mac",
      parts: [
        {
          id: "file-link",
          kind: "text",
          role: "assistant",
          status: "complete",
          text: `[The file](${prepared.viewer === "vscode" ? "" : prepared.path})`,
        },
      ],
    },
  );
  return {
    ...fixture,
    linkedFiles,
    click: async () => fixture.user.click(await screen.findByRole("link", { name: "The file" })),
    [Symbol.dispose]: () => fixture[Symbol.dispose](),
  };
}

describe("links to files that are not text", () => {
  it.each(["mac", "iPad"] as const)("plays sound in Cake on the %s", async (device) => {
    using fixture = chat(sound, device);
    await fixture.click();
    const dialog = await screen.findByRole("dialog", { name: sound.path });
    const player = dialog.querySelector("audio")!;
    expect(player.controls).toBe(true);
    expect(player.getAttribute("src")).toBe(`/linked-files/${token}`);
    expect(fixture.linkedFiles.open).not.toHaveBeenCalled();
    // A codec that this browser lacks.
    fireEvent.error(player);
    expect(within(dialog).getByText("Cake can't play this file. 2.0 MB.")).toBeDefined();
    await fixture.user.click(
      within(dialog).getByRole("button", {
        name: device === "mac" ? "Open in default app" : "Download file",
      }),
    );
    expect(fixture.linkedFiles.open).toHaveBeenCalledTimes(device === "mac" ? 1 : 0);
    expect(fixture.linkedFiles.download).toHaveBeenCalledTimes(device === "mac" ? 0 : 1);
  });

  it("opens another file in its default app with one click on the Mac", async () => {
    using fixture = chat(document, "mac");
    await fixture.click();
    await waitFor(() =>
      expect(fixture.linkedFiles.open).toHaveBeenCalledExactlyOnceWith(token, expect.anything()),
    );
    expect(screen.queryByRole("dialog", { name: path })).toBeNull();
    expect(screen.queryByText("Shown in Finder")).toBeNull();
  });

  it("says why a file that could run was only shown in Finder", async () => {
    using fixture = chat(document, "mac");
    fixture.linkedFiles.open.mockResolvedValue("finder");
    await fixture.click();
    expect(await screen.findByText("Shown in Finder")).toBeDefined();
    expect(screen.getByText(/this file could run something/)).toBeDefined();
  });

  it("offers Finder when no app opens the file", async () => {
    using fixture = chat(document, "mac");
    fixture.linkedFiles.open.mockRejectedValue(new Error("No application"));
    await fixture.click();
    expect(await screen.findByText("No app opened this file")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Show in Finder" }));
    expect(fixture.linkedFiles.showInFinder).toHaveBeenCalledExactlyOnceWith(
      token,
      expect.anything(),
    );
  });

  it("opens nothing on the Mac from another device, and offers a download there", async () => {
    using fixture = chat(document, "iPad");
    await fixture.click();
    const dialog = await screen.findByRole("dialog", { name: path });
    expect(within(dialog).getByText(/It is on the computer that runs Cake/)).toBeDefined();
    expect(within(dialog).queryByRole("button", { name: /Finder|default app/ })).toBeNull();
    await fixture.user.click(within(dialog).getByRole("button", { name: "Download file" }));
    expect(fixture.linkedFiles.download).toHaveBeenCalledExactlyOnceWith(token, expect.anything());
    expect(fixture.linkedFiles.open).not.toHaveBeenCalled();
    expect(fixture.linkedFiles.showInFinder).not.toHaveBeenCalled();
  });

  it("only says where a folder is on another device", async () => {
    using fixture = chat({ ...document, folder: true }, "iPad");
    await fixture.click();
    const dialog = await screen.findByRole("dialog", { name: path });
    expect(within(dialog).getByText(/This folder is on the computer/)).toBeDefined();
    expect(within(dialog).queryByRole("button", { name: "Download file" })).toBeNull();
  });

  it("does not open another app when an agent navigates to the file", async () => {
    using fixture = chat(document, "mac");
    const session = fixture.root.sessionRegistry.findSession(editorSessionId)!;
    await act(async () => {
      await expect(
        session.editorSelectionsStore.write(
          [{ kind: "absolute-file", path, range: { start: { line: 0 } } }],
          true,
        ),
      ).rejects.toThrow("The user can open it by clicking a link");
    });
    expect(fixture.linkedFiles.open).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: path })).toBeNull();
  });
});
