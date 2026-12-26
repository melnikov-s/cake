import { Effect, Schema } from "effect";
import type { ApplicationState as ApplicationValue } from "../../contracts/application/application-data";
import {
  ApplicationState as ApplicationStateSchema,
  defaultProjectSettings,
} from "../../contracts/application/application-data";
import { canonicalBrowserAddress } from "../../contracts/browser/browser-address";
import {
  BROWSER_FAVORITES_MAX,
  canonicalBrowserFavorites,
  type BrowserFavorite,
  type BrowserPreferencesChange,
  type BrowserPreferencesScope,
} from "../../contracts/browser/browser-preferences";
import { ApplicationState } from "../../services/storage/ApplicationState";

class BrowserPreferencesError extends Schema.TaggedError<BrowserPreferencesError>()(
  "BrowserPreferencesError",
  { message: Schema.String },
) {}

const fail = (message: string) => Effect.fail(new BrowserPreferencesError({ message }));

interface ScopePreferences {
  readonly home?: string;
  readonly favorites?: ReadonlyArray<BrowserFavorite>;
}

/** One scope's favorites; undefined when the scope's project is not registered. */
const favoritesIn = (state: ApplicationValue, scope: BrowserPreferencesScope) => {
  if (scope === null) return state.browserFavorites ?? [];
  const project = state.projects.find(({ path }) => path === scope);
  return project && (project.settings?.browserFavorites ?? []);
};

const patchScope = (
  state: ApplicationValue,
  scope: BrowserPreferencesScope,
  { home, favorites }: ScopePreferences,
): ApplicationValue => {
  const browserFavorites = favorites && canonicalBrowserFavorites(favorites);
  if (scope === null)
    return {
      ...state,
      ...(home === undefined ? null : { browserHomeUrl: home.trim() }),
      ...(browserFavorites && { browserFavorites }),
    };
  return {
    ...state,
    projects: state.projects.map((project) =>
      project.path === scope
        ? {
            ...project,
            settings: {
              ...(project.settings ?? defaultProjectSettings()),
              ...(home === undefined ? null : { browserDefaultUrl: home.trim() }),
              ...(browserFavorites && { browserFavorites }),
            },
          }
        : project,
    ),
  };
};

const transition = Effect.fn("BrowserPreferences.transition")(function* (
  state: ApplicationValue,
  change: BrowserPreferencesChange,
) {
  const favorites = favoritesIn(state, change.scope);
  if (!favorites) return yield* fail("That Project is not registered");
  if (change._tag === "SetHome") return patchScope(state, change.scope, { home: change.url });
  if (change._tag === "AddFavorite") {
    const url = canonicalBrowserAddress(change.favorite.url);
    if (favorites.some((favorite) => favorite.url === url)) return state;
    if (favorites.length >= BROWSER_FAVORITES_MAX)
      return yield* fail(`A list can hold at most ${BROWSER_FAVORITES_MAX} favorites`);
    return patchScope(state, change.scope, { favorites: [...favorites, change.favorite] });
  }
  const favorite = favorites.find(({ url }) => url === change.url);
  if (!favorite) return yield* fail("That favorite no longer exists");
  if (change._tag === "RenameFavorite")
    return patchScope(state, change.scope, {
      favorites: favorites.map((item) =>
        item === favorite ? { ...item, name: change.name } : item,
      ),
    });
  const removed = patchScope(state, change.scope, {
    favorites: favorites.filter((item) => item !== favorite),
  });
  if (change._tag === "RemoveFavorite") return removed;
  const destination = favoritesIn(removed, change.to)?.filter(({ url }) => url !== favorite.url);
  if (!destination) return yield* fail("That Project is not registered");
  if (destination.length >= BROWSER_FAVORITES_MAX)
    return yield* fail(`A list can hold at most ${BROWSER_FAVORITES_MAX} favorites`);
  return patchScope(removed, change.to, {
    favorites: destination.toSpliced(change.index, 0, favorite),
  });
});

/** Every change is one transaction, so moving a favorite between lists never loses or copies it. */
export const change = Effect.fn("BrowserPreferences.change")(function* (
  input: BrowserPreferencesChange,
) {
  return yield* (yield* ApplicationState).transact((current) =>
    transition(current, input).pipe(
      Effect.flatMap((next) => Schema.decodeUnknownEffect(ApplicationStateSchema)(next)),
      Effect.mapError((cause) => new BrowserPreferencesError({ message: cause.message })),
    ),
  );
});

/** Replace the all-projects list, as settings.update does. */
export const setFavorites = Effect.fn("BrowserPreferences.setFavorites")(function* (
  favorites: ReadonlyArray<BrowserFavorite>,
) {
  return yield* (yield* ApplicationState).transact((current) =>
    Effect.succeed(patchScope(current, null, { favorites })),
  );
});
