import { Predicate } from "effect";
import type { StoreSnapshot } from "r-state-tree";
import type { JsonObject, JsonValue } from "../serialization/json-contract";
import {
  appearanceKeys,
  defaultAppearanceValues,
  readAppearance,
  settingKeys,
  type Appearance,
  type AppearanceChoices,
  type AppearanceKey,
} from "./appearance";

/** A Store snapshot, or the JSON that it was saved as. */
type SavedSnapshot = JsonValue | StoreSnapshot | undefined;

/** Builds before appearance.json saved Cake's appearance in the window snapshot, as the state of
 * the appearance Store. */
const record = (value: SavedSnapshot): JsonObject =>
  // SAFETY: a snapshot is JSON, so an object in it has only JSON values.
  Predicate.isObject(value) && !Array.isArray(value) ? (value as JsonObject) : {};
const childOf = (node: SavedSnapshot, name: string) => record(record(record(node).children)[name]);
const appearanceState = (snapshot: SavedSnapshot) =>
  record(childOf(childOf(snapshot, "settingsStore"), "appearance").state);
const isEarlierKey = (key: string) =>
  key === "importedThemes" || appearanceKeys.some((known) => known === key);

function withState<Snapshot extends SavedSnapshot>(
  snapshot: Snapshot,
  state: JsonObject,
): Snapshot {
  const settings = childOf(snapshot, "settingsStore");
  const appearance = { children: {}, ...childOf(settings, "appearance"), state };
  const next: SavedSnapshot = {
    ...record(snapshot),
    children: {
      ...record(record(snapshot).children),
      settingsStore: {
        state: {},
        ...settings,
        children: { ...record(settings.children), appearance },
      },
    },
  };
  // SAFETY: the same snapshot with other JSON in one Store's state.
  return next as Snapshot;
}

/** Undefined once a window of this build has saved its state. */
export function earlierAppearanceState(snapshot: SavedSnapshot): JsonObject | undefined {
  const earlier = Object.entries(appearanceState(snapshot)).filter(([key]) => isEarlierKey(key));
  return earlier.length ? Object.fromEntries(earlier) : undefined;
}

export const withEarlierAppearance = <Snapshot extends SavedSnapshot>(
  snapshot: Snapshot,
  earlier: JsonObject,
) => withState(snapshot, { ...appearanceState(snapshot), ...earlier });

export const withoutEarlierAppearance = <Snapshot extends SavedSnapshot>(snapshot: Snapshot) =>
  earlierAppearanceState(snapshot)
    ? withState(
        snapshot,
        Object.fromEntries(
          Object.entries(appearanceState(snapshot)).filter(([key]) => !isEarlierKey(key)),
        ),
      )
    : snapshot;

export function earlierAppearance(snapshot: SavedSnapshot): Appearance | undefined {
  const state = earlierAppearanceState(snapshot);
  return state && readAppearance(state, state.importedThemes);
}

/** What an earlier build showed on another device, as far as it differs from Cake's appearance. */
export function ownFromEarlier(earlier: Appearance, cake: Appearance): Appearance {
  const { todoListLayout: _, ...defaults } = defaultAppearanceValues;
  const shown: AppearanceChoices = { ...defaults, ...earlier.values };
  const followed = { ...defaultAppearanceValues, ...cake.values };
  const differs = (key: AppearanceKey) => shown[key] !== undefined && shown[key] !== followed[key];
  return {
    values: Object.fromEntries(
      Object.entries(shown).filter(([key]) =>
        // SAFETY: the keys of AppearanceChoices.
        settingKeys(key as AppearanceKey).some((member) => differs(member)),
      ),
    ),
    importedThemes: earlier.importedThemes,
  };
}
