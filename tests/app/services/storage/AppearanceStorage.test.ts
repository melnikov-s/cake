import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer } from "effect";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  defaultApplicationState,
  type TodoListLayout,
} from "../../../../src/contracts/application/application-data";
import type { JsonObject } from "../../../../src/contracts/serialization/json-contract";
import {
  changeCakeAppearance,
  getAppearance,
  initializeAppearance,
} from "../../../../src/domain/application/appearance";
import { BootstrapLive } from "../../../../src/main/BootstrapLive";
import { makeAppearanceStorageLive } from "../../../../src/services/storage/AppearanceStorage";
import {
  makeWindowStateStorageLive,
  WINDOW_STATE_DOCUMENT_VERSION,
  WindowStateStorage,
} from "../../../../src/services/storage/WindowStateStorage";
import { fakeApplicationState } from "../../../helpers/fakes/applicationState";

const ocean = {
  id: "ocean",
  name: "Ocean",
  type: "dark",
  colors: { "editor.background": "#102030" },
  tokenColors: [],
  semanticTokenColors: {},
  semanticHighlighting: true,
} as const;
const earlier = {
  theme: "dark",
  dynamicThemeEnabled: true,
  darkStart: "20:15",
  darkEnd: "06:45",
  blindersEnabled: true,
  lightTheme: "bundled:solarized-light",
  darkTheme: "imported:ocean",
  importedThemes: [ocean],
  projectAvatarsEnabled: false,
  sessionAvatarsEnabled: true,
  sidebarCharactersEnabled: true,
  workLogViewMode: "log",
  workLogsExpansion: "expanded",
};
const snapshot = (state: JsonObject) => ({
  state: { kept: true },
  children: { settingsStore: { state: {}, children: { appearance: { state, children: {} } } } },
});

/** One computer's saved files, on which Cake starts again and again. */
async function computer() {
  const directory = await mkdtemp(join(tmpdir(), "cake-appearance-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const windowFile = join(directory, "window-state.json");
  const appearanceFile = join(directory, "appearance.json");
  return {
    directory,
    windowFile,
    appearanceFile,
    /** As the build before appearance.json did, which wrote every value. */
    earlierBuildSaves: (state: JsonObject) =>
      writeFile(
        windowFile,
        JSON.stringify({ version: WINDOW_STATE_DOCUMENT_VERSION, data: snapshot(state) }),
      ),
    window: async () => JSON.parse(await readFile(windowFile, "utf8")).data,
    start: <A, E>(
      use: Effect.Effect<
        A,
        E,
        Effect.Services<ReturnType<typeof changeCakeAppearance>> | WindowStateStorage
      >,
      {
        todoListLayout,
        previousBuildMayReturn = false,
        windows = true,
      }: {
        todoListLayout?: TodoListLayout;
        previousBuildMayReturn?: boolean;
        windows?: boolean;
      } = {},
    ) => {
      const state = {
        ...defaultApplicationState(),
        ...(todoListLayout ? { todoListLayout } : null),
      };
      const storage = Layer.mergeAll(
        makeAppearanceStorageLive(directory),
        fakeApplicationState({ current: () => Effect.succeed(state) }),
      );
      const windowStorage = makeWindowStateStorageLive(directory, () => previousBuildMayReturn);
      const everything = Layer.merge(storage, windowStorage);
      return Effect.runPromise(
        initializeAppearance().pipe(
          Effect.andThen(use),
          Effect.provide(
            (windows
              ? everything
              : // SAFETY: a server has no window state, and `use` doesn't ask for it then.
                (storage as unknown as typeof everything)
            ).pipe(Layer.provide(BootstrapLive)),
          ),
        ),
      );
    },
  };
}

const saveWindow = Effect.flatMap(WindowStateStorage, (storage) =>
  storage.save(snapshot({ own: { values: {}, importedThemes: [] } })),
);

describe("Cake's appearance after the update", () => {
  it("keeps everything that the Mac had, including imported themes and the to-do layout", async () => {
    const mac = await computer();
    await mac.earlierBuildSaves(earlier);
    const { importedThemes, ...values } = earlier;
    const expected = { values: { ...values, todoListLayout: "project" }, importedThemes };

    const first = await mac.start(getAppearance(), { todoListLayout: "project" });
    expect(first.appearance).toEqual(expected);

    // The window then saves its state without these, and Cake doesn't take them over twice.
    await mac.start(saveWindow, { todoListLayout: "project" });
    expect((await mac.window()).children.settingsStore.children.appearance.state).toEqual({
      own: { values: {}, importedThemes: [] },
    });
    await mac.start(changeCakeAppearance({ values: { theme: "light", todoListLayout: "flat" } }), {
      todoListLayout: "project",
    });
    const later = await mac.start(getAppearance(), { todoListLayout: "project" });
    expect(later.appearance).toEqual({
      ...expected,
      values: { ...expected.values, theme: "light", todoListLayout: "flat" },
    });
  });

  it("takes over the values it knows when another one is damaged", async () => {
    const mac = await computer();
    await mac.earlierBuildSaves({ ...earlier, theme: "sepia", darkStart: 7 });
    const { appearance } = await mac.start(getAppearance());
    expect(appearance.values).not.toHaveProperty("theme");
    expect(appearance.values).not.toHaveProperty("darkStart");
    expect(appearance.values).toMatchObject({ darkTheme: "imported:ocean", darkEnd: "06:45" });
    expect(appearance.importedThemes).toEqual([ocean]);
  });

  it("starts with nothing chosen on a new computer and on a server", async () => {
    const empty = { values: {}, importedThemes: [] };
    const mac = await computer();
    expect((await mac.start(getAppearance())).appearance).toEqual(empty);
    const server = await computer();
    const started = await server.start(getAppearance(), {
      windows: false,
      todoListLayout: "project",
    });
    expect(started.appearance).toEqual({ ...empty, values: { todoListLayout: "project" } });
  });

  it("leaves the earlier build its appearance while it may run again, and follows what it changed", async () => {
    const mac = await computer();
    await mac.earlierBuildSaves(earlier);
    const trying = { previousBuildMayReturn: true };
    await mac.start(saveWindow, trying);
    // The new build saved its window, and the earlier one would still find all of it.
    expect((await mac.window()).children.settingsStore.children.appearance.state).toEqual({
      ...earlier,
      own: { values: {}, importedThemes: [] },
    });
    await mac.start(changeCakeAppearance({ values: { theme: "light" } }), trying);
    expect((await mac.start(getAppearance(), trying)).appearance.values.theme).toBe("light");

    // The update failed. The user changes the theme in the earlier build and updates again.
    await mac.earlierBuildSaves({ ...earlier, darkTheme: "bundled:nord" });
    const { appearance } = await mac.start(getAppearance());
    expect(appearance.values).toMatchObject({ theme: "dark", darkTheme: "bundled:nord" });
  });

  it("changes nothing in a file that it can't read, and says so", async () => {
    const mac = await computer();
    await writeFile(mac.appearanceFile, "{ damaged");
    await mac.earlierBuildSaves(earlier);
    await expect(mac.start(changeCakeAppearance({ values: { theme: "light" } }))).rejects.toThrow(
      "can't be read",
    );
    expect(await readFile(mac.appearanceFile, "utf8")).toBe("{ damaged");
  });
});
