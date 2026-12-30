import type {
  ArtifactCatalog,
  ArtifactLineageId,
  ArtifactLink,
  ProjectWidget,
} from "../../contracts/artifacts/artifact-lineage";
import type { SessionFamily } from "../../contracts/session-families/session-family-document";

/** Follow actual links, never a path prefix or the last publisher. Prefer the focused
 * conversation's selection, then Project Chat, then the other project families. */
export function selectProjectWidgets(
  catalog: ArtifactCatalog,
  chatId: string,
  families: readonly SessionFamily[],
  activeId?: string,
  members: readonly string[] = [],
): ProjectWidget[] {
  const sessions = new Map<string, string | undefined>([[chatId, undefined]]);
  for (const id of members) sessions.set(id, undefined);
  for (const family of families) {
    if (sessions.has(family.parentSessionId)) sessions.set(family.parentSessionId, family.familyId);
    for (const child of family.children)
      if (sessions.has(child.sessionId)) sessions.set(child.sessionId, family.familyId);
  }
  const direct = new Map<string, ArtifactLink[]>();
  const shared = new Map<string, ArtifactLink[]>();
  for (const link of catalog.links) {
    const { target } = link;
    const index = target.type === "session" ? direct : shared;
    const id = target.type === "session" ? target.sessionId : target.familyId;
    const links = index.get(id) ?? [];
    links.push(link);
    index.set(id, links);
  }
  const selected = new Map<ArtifactLineageId, { sessionId: string; link: ArtifactLink }>();
  const select = (sessionId: string) => {
    const familyId = sessions.get(sessionId);
    for (const links of [direct.get(sessionId), familyId && shared.get(familyId)]) {
      if (!links) continue;
      for (const link of links)
        if (!selected.has(link.lineageId)) selected.set(link.lineageId, { sessionId, link });
    }
  };
  if (activeId && sessions.has(activeId)) select(activeId);
  for (const sessionId of sessions.keys()) select(sessionId);
  const items: ProjectWidget[] = [];
  for (const { id, latestRevision, revisions } of catalog.lineages) {
    const entry = selected.get(id);
    if (!entry) continue;
    const { selection } = entry.link;
    const revision = selection.mode === "pinned" ? selection.revision : latestRevision;
    const metadata = revisions.find((value) => value.revision === revision);
    if (metadata?.kind !== "widget") continue;
    items.push({
      lineageId: id,
      sessionId: entry.sessionId,
      revision,
      latestRevision,
      title: metadata.title ?? id,
      ...(metadata.description ? { description: metadata.description } : null),
      publishedAt: metadata.publishedAt,
    });
  }
  return items.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}
