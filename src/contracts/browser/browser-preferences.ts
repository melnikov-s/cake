import { Schema } from "effect";
import {
  BROWSER_ADDRESS_MAX_LENGTH,
  browserAddressProblem,
  browserHomeProblem,
  canonicalBrowserAddress,
} from "./browser-address";

export const BROWSER_FAVORITE_NAME_MAX_LENGTH = 120;
export const BROWSER_FAVORITES_MAX = 100;

const address = Schema.String.check(Schema.isMaxLength(BROWSER_ADDRESS_MAX_LENGTH));

/** Empty clears the home page. */
export const BrowserHomeAddress = address.check(
  Schema.makeFilter((value) => browserHomeProblem(value) ?? true),
);

const FavoriteName = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(BROWSER_FAVORITE_NAME_MAX_LENGTH),
);

/** Identified by its address within one list. */
export const BrowserFavorite = Schema.Struct({
  name: FavoriteName,
  url: address.check(Schema.makeFilter((value) => browserAddressProblem(value) ?? true)),
});
export interface BrowserFavorite extends Schema.Schema.Type<typeof BrowserFavorite> {}

export const BrowserFavorites = Schema.Array(BrowserFavorite).check(
  Schema.isMaxLength(BROWSER_FAVORITES_MAX),
  Schema.makeFilter(
    (favorites) =>
      new Set(favorites.map(({ url }) => canonicalBrowserAddress(url))).size === favorites.length ||
      "Each address can be in a list only once.",
  ),
);

/** A registered project's path, or null for all projects. */
const Scope = Schema.NullOr(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_096)));
export type BrowserPreferencesScope = typeof Scope.Type;

export const BrowserPreferencesChange = Schema.TaggedUnion({
  SetHome: { scope: Scope, url: BrowserHomeAddress },
  AddFavorite: { scope: Scope, favorite: BrowserFavorite },
  RenameFavorite: { scope: Scope, url: address, name: FavoriteName },
  RemoveFavorite: { scope: Scope, url: address },
  /** `index` is the position in the destination list once the favorite has left its own. */
  MoveFavorite: {
    scope: Scope,
    url: address,
    to: Scope,
    index: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: BROWSER_FAVORITES_MAX })),
  },
});
export type BrowserPreferencesChange = typeof BrowserPreferencesChange.Type;

export const canonicalBrowserFavorites = (favorites: ReadonlyArray<BrowserFavorite>) =>
  favorites.map(({ name, url }) => ({ name, url: canonicalBrowserAddress(url) }));
