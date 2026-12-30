import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { WINDOW_STATE_DOCUMENT_VERSION } from "../../src/services/storage/WindowStateStorage";
import { openSettings } from "./harness/navigation";
import { startCake } from "./harness/start-cake";

const ocean = {
  id: "ocean",
  name: "Ocean",
  type: "dark",
  colors: { "editor.background": "#102030", "editor.foreground": "#eeeeee" },
  tokenColors: [],
  semanticTokenColors: {},
  semanticHighlighting: true,
};
const background = () => document.documentElement.style.getPropertyValue("--background");

it("opens with the Mac's own appearance after the update, and keeps a change to it", async () => {
  let userData = "";
  const cake = await startCake({
    state: () => ({ todoListLayout: "project" }),
    // What the build before this one saved.
    files: async ({ home }) => {
      userData = join(home, "..", "user-data");
      await mkdir(userData, { recursive: true });
      const appearance = {
        theme: "dark",
        darkTheme: "imported:ocean",
        importedThemes: [ocean],
        sidebarCharactersEnabled: true,
      };
      await writeFile(
        join(userData, "window-state.json"),
        JSON.stringify({
          version: WINDOW_STATE_DOCUMENT_VERSION,
          data: {
            state: {},
            children: {
              settingsStore: {
                state: {},
                children: { appearance: { state: appearance, children: {} } },
              },
            },
          },
        }),
      );
    },
  });
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(background()).toBe("#102030");
  expect(await screen.findByRole("combobox", { name: "To-do list layout" })).toHaveProperty(
    "value",
    "project",
  );

  await openSettings(cake);
  await cake.user.click(await screen.findByRole("button", { name: "Appearance" }));
  expect(screen.getByRole("button", { name: "Ocean theme" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(
    screen.getByRole("switch", { name: "Show session characters" }).getAttribute("aria-checked"),
  ).toBe("true");
  // The Mac app's Settings stay as they were.
  expect(screen.queryByText("Use Cake’s setting")).toBeNull();
  expect(screen.getByText("Application")).toBeDefined();
  await cake.user.click(screen.getByRole("button", { name: "Light" }));

  await cake.restart();
  expect(document.documentElement.dataset.theme).toBe("light");
  const saved = await readFile(join(cake.folders.state, "appearance.json"), "utf8");
  expect(JSON.parse(saved).appearance).toEqual({
    values: {
      theme: "light",
      darkTheme: "imported:ocean",
      sidebarCharactersEnabled: true,
      todoListLayout: "project",
    },
    importedThemes: [ocean],
  });
  await waitFor(async () => {
    const window = await readFile(join(userData, "window-state.json"), "utf8");
    expect(window).not.toContain('importedThemes":[{');
  });
});
