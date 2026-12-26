import { it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { describe, expect } from "vitest";
import {
  defaultApplicationState,
  defaultProjectSettings,
  type ApplicationState as ApplicationValue,
} from "../../../src/contracts/application/application-data";
import {
  browserAddressProblem,
  browserHomeProblem,
  browserHomeUrl,
  canonicalBrowserAddress,
  normalizeBrowserAddress,
} from "../../../src/contracts/browser/browser-address";
import { browserMenuGroups } from "../../../src/contracts/browser/browser-menu";
import {
  BROWSER_FAVORITES_MAX,
  BrowserFavorites,
  type BrowserPreferencesChange,
} from "../../../src/contracts/browser/browser-preferences";
import * as application from "../../../src/domain/application/application";
import * as browserPreferences from "../../../src/domain/browser/browserPreferences";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../../src/services/storage/ApplicationStorage";

const at = "2026-01-01T00:00:00.000Z";
const project = (path: string, settings = {}) => ({
  path,
  name: path.slice(1),
  addedAt: at,
  lastOpenedAt: at,
  settings: { ...defaultProjectSettings(), ...settings },
});

/** Fresh owners over one saved document stand in for restarts. */
const storage = (initial: Partial<ApplicationValue>) => {
  const disk = { state: { ...defaultApplicationState(), ...initial } };
  const run = <A, E>(effect: Effect.Effect<A, E, ApplicationState>) =>
    Effect.gen(function* () {
      yield* (yield* ApplicationState).initialize();
      return yield* effect;
    }).pipe(
      Effect.provide(
        ApplicationState.layer.pipe(
          Layer.provide(
            Layer.succeed(
              ApplicationStorage,
              ApplicationStorage.of({
                load: () => Effect.succeed({ state: disk.state, source: "current" }),
                save: (state) => Effect.sync(() => void (disk.state = state)),
              }),
            ),
          ),
        ),
      ),
    );
  return {
    change: (change: BrowserPreferencesChange) => run(browserPreferences.change(change)),
    run,
    names: (scope: string | null) =>
      (scope === null
        ? disk.state.browserFavorites
        : disk.state.projects.find(({ path }) => path === scope)?.settings?.browserFavorites
      )?.map(({ name }) => name) ?? [],
    disk,
  };
};
const favorite = (name: string) => ({ name, url: `https://${name.toLowerCase()}.example/` });

describe("browser addresses", () => {
  it.each([
    ["localhost:3000", "http://localhost:3000"],
    ["127.0.0.1:5173/app?x=1", "http://127.0.0.1:5173/app?x=1"],
    [" excalidraw.com ", "http://excalidraw.com"],
    ["https://excalidraw.com/#room=1", "https://excalidraw.com/#room=1"],
    ["about:blank", "about:blank"],
    ["", "https://www.google.com/"],
  ])("loads %j as %s", (typed, loaded) => {
    expect(normalizeBrowserAddress(typed)).toBe(loaded);
    if (typed) expect(browserAddressProblem(typed)).toBeUndefined();
  });

  it.each(["", "not an address", "http://", "javascript:alert(1)", "mailto:a@b.c", "foo://bar"])(
    "rejects %j",
    (typed) => expect(browserAddressProblem(typed)).toBeDefined(),
  );

  it("accepts a backend preview as a favorite but not as a home page, and never its tunnel", () => {
    expect(browserAddressProblem("backend://localhost:5173/a")).toBeUndefined();
    expect(browserHomeProblem("backend://localhost:5173/a")).toBeDefined();
    expect(browserAddressProblem("backend://example.com:5173/")).toBeDefined();
    expect(
      browserAddressProblem(`http://preview-${"a".repeat(32)}.localhost:50000/`),
    ).toBeDefined();
  });

  it("falls back from the project's home page to all projects', then Google", () => {
    expect(browserHomeUrl("https://p.example/", "https://all.example/")).toBe("https://p.example/");
    expect(browserHomeUrl(" ", "https://all.example/")).toBe("https://all.example/");
    expect(browserHomeUrl(undefined, "https://all.example/")).toBe("https://all.example/");
    expect(browserHomeUrl("", "")).toBe("https://www.google.com/");
  });

  it("treats two spellings of one page as the same favorite", () => {
    expect(canonicalBrowserAddress("Excalidraw.com")).toBe("http://excalidraw.com/");
    expect(
      Schema.is(BrowserFavorites)([
        { name: "One", url: "excalidraw.com" },
        { name: "Two", url: "http://excalidraw.com/" },
      ]),
    ).toBe(false);
  });
});

describe("browser menus", () => {
  it("offers only the all-projects choices without a project", () => {
    const menu = {
      _tag: "Page" as const,
      favorite: { allProjects: true, project: false },
      home: { allProjects: false, project: false },
    };
    const labels = (name?: string) =>
      browserMenuGroups(menu, name).map((group) => group.map(({ label }) => label));
    expect(labels("cake")).toEqual([
      ["Favorite for All Projects", "Favorite for cake"],
      ["Home Page for All Projects", "Home Page for cake"],
    ]);
    expect(labels()).toEqual([["Favorite for All Projects"], ["Home Page for All Projects"]]);
  });
});

describe("browser preferences", () => {
  it.effect("adds, renames, reorders, moves and removes favorites, and keeps them on restart", () =>
    Effect.gen(function* () {
      const saved = storage({ projects: [project("/a"), project("/b")] });
      for (const name of ["One", "Two", "Three"])
        yield* saved.change({ _tag: "AddFavorite", scope: null, favorite: favorite(name) });
      yield* saved.change({ _tag: "AddFavorite", scope: "/a", favorite: favorite("Mine") });
      // Adding the same page again changes nothing.
      yield* saved.change({ _tag: "AddFavorite", scope: null, favorite: favorite("One") });
      expect(saved.names(null)).toEqual(["One", "Two", "Three"]);

      const { url } = favorite("One");
      yield* saved.change({ _tag: "MoveFavorite", scope: null, url, to: null, index: 2 });
      expect(saved.names(null)).toEqual(["Two", "Three", "One"]);
      yield* saved.change({ _tag: "MoveFavorite", scope: null, url, to: "/a", index: 0 });
      expect(saved.names(null)).toEqual(["Two", "Three"]);
      expect(saved.names("/a")).toEqual(["One", "Mine"]);
      expect(saved.names("/b")).toEqual([]);
      yield* saved.change({ _tag: "RenameFavorite", scope: "/a", url, name: "First" });
      yield* saved.change({ _tag: "MoveFavorite", scope: "/a", url, to: null, index: 1 });
      expect(saved.names(null)).toEqual(["Two", "First", "Three"]);
      expect(saved.names("/a")).toEqual(["Mine"]);
      yield* saved.change({ _tag: "RemoveFavorite", scope: null, url });
      expect(saved.names(null)).toEqual(["Two", "Three"]);
    }),
  );

  it.effect("moving to a list that has the page keeps one copy", () =>
    Effect.gen(function* () {
      const saved = storage({
        browserFavorites: [favorite("One")],
        projects: [project("/a", { browserFavorites: [{ ...favorite("One"), name: "Old" }] })],
      });
      const { url } = favorite("One");
      yield* saved.change({ _tag: "MoveFavorite", scope: null, url, to: "/a", index: 0 });
      expect(saved.names(null)).toEqual([]);
      expect(saved.names("/a")).toEqual(["One"]);
    }),
  );

  it.effect("rejects a change it cannot make and leaves both lists as they were", () =>
    Effect.gen(function* () {
      const full = Array.from({ length: BROWSER_FAVORITES_MAX }, (_, index) =>
        favorite(`f${index}`),
      );
      const saved = storage({
        browserFavorites: [favorite("One")],
        projects: [project("/a", { browserFavorites: full })],
      });
      const { url } = favorite("One");
      for (const to of ["/a", "/missing"])
        yield* Effect.flip(saved.change({ _tag: "MoveFavorite", scope: null, url, to, index: 0 }));
      yield* Effect.flip(
        saved.change({ _tag: "AddFavorite", scope: "/missing", favorite: favorite("Two") }),
      );
      expect(saved.names(null)).toEqual(["One"]);
      expect(saved.names("/a")).toHaveLength(BROWSER_FAVORITES_MAX);
    }),
  );

  it.effect("sets and clears each home page on its own", () =>
    Effect.gen(function* () {
      const saved = storage({ projects: [project("/a"), project("/b")] });
      yield* saved.change({ _tag: "SetHome", scope: null, url: "localhost:3000" });
      yield* saved.change({ _tag: "SetHome", scope: "/a", url: "https://a.example/" });
      expect(saved.disk.state.browserHomeUrl).toBe("localhost:3000");
      expect(saved.disk.state.projects.map(({ settings }) => settings?.browserDefaultUrl)).toEqual([
        "https://a.example/",
        undefined,
      ]);
      yield* saved.change({ _tag: "SetHome", scope: "/a", url: "" });
      expect(saved.disk.state.projects[0]?.settings?.browserDefaultUrl).toBe("");
      expect(saved.disk.state.browserHomeUrl).toBe("localhost:3000");
    }),
  );

  it.effect("saving Project settings keeps favorites and checks only a changed home page", () =>
    Effect.gen(function* () {
      const saved = storage({
        projects: [
          project("/a", {
            browserDefaultUrl: "saved before checks",
            browserFavorites: [favorite("Mine")],
          }),
        ],
      });
      const save = (browserDefaultUrl: string) =>
        saved.run(
          application.setProjectSettings("/a", {
            ...defaultProjectSettings(),
            customInstructions: "Edited",
            browserDefaultUrl,
          }),
        );
      yield* save("saved before checks");
      expect(saved.disk.state.projects[0]?.settings).toMatchObject({
        customInstructions: "Edited",
        browserDefaultUrl: "saved before checks",
        browserFavorites: [favorite("Mine")],
      });
      yield* Effect.flip(save("javascript:alert(1)"));
      expect(saved.disk.state.projects[0]?.settings?.browserDefaultUrl).toBe("saved before checks");
    }),
  );
});
