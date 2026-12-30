import type { StoreChildSnapshot, StoreSnapshot } from "r-state-tree";
import { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";

type Modes = ReadonlyArray<ProjectSessionPresentationMode>;

const child = (snapshot: StoreSnapshot | undefined, name: string) => {
  const value = snapshot?.children?.[name];
  return value && !Array.isArray(value) ? value : undefined;
};

/** Chats saved in any other mode open in the normal one. */
const inModes = (sessions: ReadonlyArray<StoreChildSnapshot | null>, modes: Modes) =>
  sessions.map((session) => {
    const mode = session?.state?.presentationMode;
    return session && mode !== undefined && !modes.some((available) => available === mode)
      ? { ...session, state: { ...session.state, presentationMode: "normal" } }
      : session;
  });

function withCakeChatModes(snapshot: StoreSnapshot, modes: Modes): StoreSnapshot {
  const collection = child(snapshot, "cakeChatCollectionStore");
  const registry = child(collection, "registry");
  const sessions = registry?.children?.sessions;
  if (!collection || !registry || !Array.isArray(sessions)) return snapshot;
  return {
    ...snapshot,
    children: {
      ...snapshot.children,
      cakeChatCollectionStore: {
        ...collection,
        children: {
          ...collection.children,
          registry: {
            ...registry,
            children: {
              ...registry.children,
              sessions: inModes(sessions, modes),
            },
          },
        },
      },
    },
  };
}

/** A chat saved in a mode Cake no longer has opens in the normal one. */
export const withKnownPresentationModes = (snapshot: StoreSnapshot) =>
  withCakeChatModes(snapshot, ProjectSessionPresentationMode.literals);

/** Where VS Code can't be shown, a chat saved in Code mode opens in the normal one, before anything
 * lays out for the editor. Expects parked Project Sessions. */
export function withoutEditorMode(snapshot: StoreSnapshot): StoreSnapshot {
  const modes: Modes = ProjectSessionPresentationMode.literals.filter((mode) => mode !== "vscode");
  const chats = withCakeChatModes(snapshot, modes);
  const registry = child(chats, "sessionRegistry");
  const parked = registry?.state?.parkedSessions;
  if (!registry || !Array.isArray(parked)) return chats;
  return {
    ...chats,
    children: {
      ...chats.children,
      sessionRegistry: {
        ...registry,
        state: {
          ...registry.state,
          // SAFETY: parkProjectSessionSnapshots collects these child snapshots.
          parkedSessions: inModes(parked as StoreChildSnapshot[], modes),
        },
      },
    },
  };
}
