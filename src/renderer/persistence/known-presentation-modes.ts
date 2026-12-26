import { Schema } from "effect";
import type { StoreSnapshot } from "r-state-tree";
import { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";

const isKnownMode = Schema.is(ProjectSessionPresentationMode);

const child = (snapshot: StoreSnapshot | undefined, name: string) => {
  const value = snapshot?.children?.[name];
  return value && !Array.isArray(value) ? value : undefined;
};

/** A chat saved in a mode Cake no longer has opens in the normal one. */
export function withKnownPresentationModes(snapshot: StoreSnapshot): StoreSnapshot {
  const collection = child(snapshot, "cakeChatCollectionStore");
  const registry = child(collection, "registry");
  const sessions = registry?.children?.sessions;
  if (!collection || !registry || !Array.isArray(sessions)) return snapshot;
  const known = sessions.map((session) => {
    const mode = session?.state?.presentationMode;
    return session && mode !== undefined && !isKnownMode(mode)
      ? { ...session, state: { ...session.state, presentationMode: "normal" } }
      : session;
  });
  return {
    ...snapshot,
    children: {
      ...snapshot.children,
      cakeChatCollectionStore: {
        ...collection,
        children: {
          ...collection.children,
          registry: { ...registry, children: { ...registry.children, sessions: known } },
        },
      },
    },
  };
}
