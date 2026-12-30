import { Schema } from "effect";
import { startupSnapshot } from "./startup-snapshot";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import type { DesktopConnectionStore } from "../stores/DesktopConnectionStore";
import type { HostConnection } from "../stores/context/HostConnectionContext";
import { createStore, mount, type StoreSnapshot } from "r-state-tree";
import type { ArtifactWindowTarget } from "../../contracts/artifacts/artifact-window";
import type { BrowserHistoryControls } from "../stores/BrowserHistoryStore";
import type { Client } from "../client/Client";
import { RootStore } from "../stores/RootStore";
import type { RootProjection } from "../models/RootProjection";
import { migratePendingSessions } from "../persistence/migrate-pending-sessions";
import { withoutEditorMode } from "../persistence/known-presentation-modes";
import { parkProjectSessionSnapshots } from "../persistence/project-session-snapshots";

const chatTargets = Schema.is(Schema.Array(Schema.String));
const automationTargets = Schema.is(Schema.Array(Schema.Struct({ sessionId: Schema.String })));

export function mountRootStore(
  client: Client,
  snapshot: StoreSnapshot | undefined,
  flushWindowState: () => Promise<void>,
  projection: RootProjection,
  desktopConnection?: DesktopConnectionStore,
  connection?: HostConnection,
  browserHost = false,
  browserHistory?: BrowserHistoryControls,
  artifactPage?: ArtifactWindowTarget,
  editorAvailable = true,
) {
  const parked = parkProjectSessionSnapshots(
    startupSnapshot(migratePendingSessions(snapshot ?? {}), browserHost),
  );
  const initial = editorAvailable ? parked : withoutEditorMode(parked);
  // Hydrated keyed children need the same models as explicitly loaded identities.
  const chats = initial.children?.cakeChatCollectionStore;
  const registry = !Array.isArray(chats) && chats?.children?.registry;
  const targets = registry && !Array.isArray(registry) && registry.state?.targets;
  if (chatTargets(targets)) for (const id of targets) projection.ensureCakeChat(id);
  const automation = initial.children?.automationSessionsStore;
  const identities = !Array.isArray(automation) && automation?.state?.identities;
  if (automationTargets(identities))
    for (const { sessionId } of identities) projection.automationConversation(sessionId);
  const root = mount(
    createStore(RootStore, {
      client: client,
      desktopConnection,
      connection,
      browserHost,
      editorAvailable,
      browserHistory,
      artifactPage,
      projection,
      flushWindowState,
    }),
    { snapshot: initial },
  );
  if (import.meta.hot && !import.meta.env.SSR && import.meta.env.MODE !== "test")
    void import("../dev/inspector").then(({ registerRoot }) => {
      registerRoot("RootStore", root, root.signal);
      registerRoot("RootProjection", projection, root.signal);
    });
  if (artifactPage) {
    root.navigationStore.showEmptyWorkbench();
    return root;
  }
  // Presentation is session-local; a previously open editor/browser must not cover startup chat.
  root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID).showPresentation("normal");
  return root;
}
