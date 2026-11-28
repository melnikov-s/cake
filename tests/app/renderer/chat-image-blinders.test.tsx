/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { ImagePreview } from "../../../src/renderer/components/image-preview";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("hides pending pixels and can remove blinders from an unreadable image without changing its source", () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);
  using fixture = createRendererStoreFixture();
  fixture.root.settingsStore.appearance.setTheme("dark");
  fixture.root.settingsStore.appearance.setBlindersEnabled(true);
  const view = (src: string) => (
    <StoreProvider store={fixture.root}>
      <ImagePreview src={src} alt="Photo" />
    </StoreProvider>
  );
  const rendered = render(view("/sample.png"));
  const image = screen.getByRole("img", { name: "Photo" });
  expect(image.classList.contains("dark:opacity-0")).toBe(true);
  expect(screen.queryByRole("button", { name: "Remove blinders" })).toBeNull();
  Object.defineProperties(image, {
    naturalWidth: { value: 640 },
    naturalHeight: { value: 480 },
  });
  fireEvent.load(image);
  expect(image.classList.contains("dark:opacity-0")).toBe(false);
  expect(image.classList.contains("dark:brightness-[0.25]")).toBe(true);
  const reveal = screen.getByRole("button", { name: "Remove blinders" });
  expect(reveal.textContent).toBe("");
  fireEvent.click(reveal);
  expect(image.classList.contains("dark:brightness-[0.25]")).toBe(false);
  expect(image.getAttribute("src")).toBe("/sample.png");
  expect(screen.queryByRole("button", { name: /blinders/ })).toBeNull();

  rendered.rerender(view("/another.png"));
  expect(screen.getByRole("img", { name: "Photo" }).classList.contains("dark:opacity-0")).toBe(
    true,
  );
  expect(screen.queryByRole("button", { name: /blinders/ })).toBeNull();
});
