import { Predicate } from "effect";
import type { StoreSnapshot } from "r-state-tree";
import { boundNavigationHistory } from "../lib/navigation-history";

function boundField(
  store: StoreSnapshot | undefined,
  entriesKey: string,
  cursorKey: string,
): StoreSnapshot | undefined {
  const entries = store?.state?.[entriesKey];
  const cursor = store?.state?.[cursorKey];
  if (!store || !Array.isArray(entries) || !Predicate.isNumber(cursor)) return store;
  const bounded = boundNavigationHistory(entries, cursor);
  return bounded.entries === entries
    ? store
    : {
        ...store,
        state: { ...store.state, [entriesKey]: bounded.entries, [cursorKey]: bounded.cursor },
      };
}

const child = (snapshot: StoreSnapshot | undefined, name: string) => {
  const value = snapshot?.children?.[name];
  return value && !Array.isArray(value) ? value : undefined;
};

const withChild = (snapshot: StoreSnapshot, name: string, value: StoreSnapshot | undefined) =>
  value ? { ...snapshot, children: { ...snapshot.children, [name]: value } } : snapshot;

/** Shrinks histories saved before Back and Forward had a limit. */
export function boundSavedHistory(snapshot: StoreSnapshot): StoreSnapshot {
  const layout = (parent: StoreSnapshot) =>
    withChild(
      parent,
      "sessionLayoutStore",
      boundField(child(parent, "sessionLayoutStore"), "history", "historyCursor"),
    );
  const collection = child(snapshot, "cakeChatCollectionStore");
  return withChild(
    withChild(
      layout(snapshot),
      "appShellStore",
      boundField(child(snapshot, "appShellStore"), "sessionHistory", "sessionHistoryCursor"),
    ),
    "cakeChatCollectionStore",
    collection && layout(collection),
  );
}
