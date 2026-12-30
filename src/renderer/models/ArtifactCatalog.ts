import { Model, applySnapshot, batch, child, observable, transient } from "r-state-tree";
import type {
  ArtifactLineageDetail,
  ArtifactLineageSummary,
  ArtifactLink as ArtifactLinkValue,
  ArtifactRevision as ArtifactRevisionValue,
  ArtifactRevisionMetadata,
  ArtifactReferenceMetadata,
  EffectiveArtifactProjection,
} from "../../contracts/artifacts/artifact-lineage";
import { ArtifactAssociation } from "./ArtifactAssociation";
import { ArtifactLineage } from "./ArtifactLineage";
import { ArtifactLink } from "./ArtifactLink";
import { ArtifactRevision } from "./ArtifactRevision";

const revisionId = (lineageId: string, revision: number) => `${lineageId}@r${revision}`;
const linkId = (link: ArtifactLinkValue) =>
  `${link.lineageId}:${link.target.type}:${link.target.type === "session" ? link.target.sessionId : link.target.familyId}`;

const revisionSnapshot = (lineageId: string, value: ArtifactRevisionValue) => ({
  id: revisionId(lineageId, value.metadata.revision),
  lineageId,
  revision: value.metadata.revision,
  digest: value.metadata.digest,
  kind: value.metadata.kind,
  publishedAt: value.metadata.publishedAt,
  description: value.metadata.description,
  publishedBySessionId: value.metadata.publishedBySessionId,
  workingDirectory: value.metadata.workingDirectory,
  restoredFromRevision: value.metadata.restoredFromRevision,
  replacesFromRevision: value.metadata.replacesFromRevision,
});

const linkSnapshot = (value: ArtifactLinkValue) => ({
  id: linkId(value),
  lineageId: value.lineageId,
  target: value.target,
  mode: value.selection.mode,
  pinnedRevision: value.selection.mode === "pinned" ? value.selection.revision : undefined,
  createdAt: value.createdAt,
});

export class ArtifactCatalog extends Model {
  /** Read demand only, not a source revision, link pin, board sequence or widget CAS version.
   * Every mounted effective query must reconcile: a new family link need not be known here yet.
   * Readiness/reconnect uses the same signal to recover changes missed while unsubscribed. */
  @transient invalidationVersion = 0;

  invalidate() {
    this.invalidationVersion += 1;
  }

  @child(ArtifactLineage) lineages: ArtifactLineage[] = observable([]);
  @child(ArtifactLink) links: ArtifactLink[] = observable([]);
  @child(ArtifactAssociation) associations: ArtifactAssociation[] = observable([]);

  find(lineageId: string) {
    return this.lineages.find((lineage) => lineage.id === lineageId);
  }

  associationsFor(sessionId: string) {
    return this.associations.filter((association) => association.sessionId === sessionId);
  }

  upsertSummary(summary: ArtifactLineageSummary) {
    batch(() => {
      let lineage = this.find(summary.id);
      if (!lineage) {
        lineage = ArtifactLineage.create({
          id: summary.id,
          createdAt: summary.createdAt,
          latestRevision: summary.latestRevision,
          title: summary.title,
          description: summary.description,
          global: summary.global,
          stableRef: summary.stableRef,
        });
        this.lineages.push(lineage);
      } else {
        lineage.createdAt = summary.createdAt;
        if (summary.latestRevision >= lineage.latestRevision) {
          lineage.latestRevision = summary.latestRevision;
          lineage.title = summary.title;
        }
        lineage.description = summary.description;
        lineage.global = summary.global;
        lineage.stableRef = summary.stableRef;
      }
      const existing = lineage.revision(summary.latest.revision);
      const metadata = {
        id: revisionId(summary.id, summary.latest.revision),
        lineageId: summary.id,
        revision: summary.latest.revision,
        digest: summary.latest.digest,
        kind: summary.latest.kind,
        publishedAt: summary.latest.publishedAt,
        description: summary.latest.description,
        publishedBySessionId: summary.latest.publishedBySessionId,
        workingDirectory: summary.latest.workingDirectory,
        restoredFromRevision: summary.latest.restoredFromRevision,
        replacesFromRevision: summary.latest.replacesFromRevision,
      };
      if (existing) Object.assign(existing, metadata);
      else lineage.revisions.push(ArtifactRevision.create(metadata));
    });
  }

  remove(lineageId: string) {
    batch(() => {
      for (let index = this.associations.length - 1; index >= 0; index -= 1)
        if (this.associations[index]!.lineage?.id === lineageId) this.associations.splice(index, 1);
      for (let index = this.links.length - 1; index >= 0; index -= 1)
        if (this.links[index]!.lineageId === lineageId) this.links.splice(index, 1);
      const index = this.lineages.findIndex((lineage) => lineage.id === lineageId);
      if (index >= 0) this.lineages.splice(index, 1);
    });
  }

  applyDetail(detail: ArtifactLineageDetail) {
    batch(() => {
      this.upsertSummary(detail.lineage);
      const lineage = this.find(detail.lineage.id)!;
      const ids = new Set(detail.links.map(linkId));
      for (let index = this.links.length - 1; index >= 0; index -= 1)
        if (this.links[index]!.lineageId === lineage.id && !ids.has(this.links[index]!.id))
          this.links.splice(index, 1);
      for (const value of detail.links) {
        const existing = this.links.find((link) => link.id === linkId(value));
        if (existing) applySnapshot(existing, linkSnapshot(value));
        else this.links.push(ArtifactLink.create(linkSnapshot(value)));
      }
    });
  }

  applyReferenceMetadata(metadata: ArtifactReferenceMetadata) {
    batch(() => {
      this.applyDetail(metadata);
      this.applyHistory(metadata.lineage.id, [metadata.revision]);
    });
  }

  applyHistory(lineageId: string, revisions: ReadonlyArray<ArtifactRevisionMetadata>) {
    batch(() => {
      const lineage = this.find(lineageId);
      if (!lineage) return;
      for (const metadata of revisions) {
        const existing = lineage.revision(metadata.revision);
        const value = {
          id: revisionId(lineage.id, metadata.revision),
          lineageId: lineage.id,
          revision: metadata.revision,
          digest: metadata.digest,
          kind: metadata.kind,
          publishedAt: metadata.publishedAt,
          description: metadata.description,
          publishedBySessionId: metadata.publishedBySessionId,
          workingDirectory: metadata.workingDirectory,
          restoredFromRevision: metadata.restoredFromRevision,
          replacesFromRevision: metadata.replacesFromRevision,
        };
        if (existing) Object.assign(existing, value);
        else lineage.revisions.push(ArtifactRevision.create(value));
      }
    });
  }

  upsertRevision(
    value: ArtifactRevisionValue,
    authoritativeLatestRevision: number = value.metadata.revision,
  ) {
    batch(() => {
      let lineage = this.find(value.lineageId);
      if (!lineage) {
        lineage = ArtifactLineage.create({
          id: value.lineageId,
          createdAt: value.metadata.publishedAt,
          latestRevision: authoritativeLatestRevision,
          title:
            value.metadata.revision >= authoritativeLatestRevision
              ? value.snapshot.title
              : undefined,
          stableRef: `cake://artifact/${value.lineageId}`,
        });
        this.lineages.push(lineage);
      }
      const previousLatestRevision = lineage.latestRevision;
      lineage.latestRevision = Math.max(
        previousLatestRevision,
        authoritativeLatestRevision,
        value.metadata.revision,
      );
      // Loading immutable bytes must not overwrite a title already supplied by
      // current lineage metadata for this revision (including a delayed exact read).
      if (
        value.metadata.revision >= lineage.latestRevision &&
        (value.metadata.revision > previousLatestRevision || lineage.title === undefined)
      )
        lineage.title = value.snapshot.title;
      const existing = lineage.revision(value.metadata.revision);
      // Revision bytes are immutable. Reconciliation must not replace an already-loaded
      // payload and remount widget hosts (including fullscreen) for link-only changes.
      if (existing) {
        if (!existing.snapshot) {
          applySnapshot(existing, revisionSnapshot(value.lineageId, value));
          existing.snapshot = value.snapshot;
        }
      } else {
        const revision = ArtifactRevision.create(revisionSnapshot(value.lineageId, value));
        revision.snapshot = value.snapshot;
        lineage.revisions.push(revision);
      }
    });
    return this.find(value.lineageId)!;
  }

  applyEffective(sessionId: string, values: ReadonlyArray<EffectiveArtifactProjection>) {
    batch(() => {
      const active = new Set(values.map((value) => `${sessionId}:${value.revision.lineageId}`));
      for (let index = this.associations.length - 1; index >= 0; index -= 1) {
        const association = this.associations[index]!;
        if (association.sessionId === sessionId && !active.has(association.id))
          this.associations.splice(index, 1);
      }
      for (const value of values) {
        const lineage = this.upsertRevision(value.revision, value.latestRevision);
        const canonicalLinkId = linkId(value.link);
        let link = this.links.find((candidate) => candidate.id === canonicalLinkId);
        if (link) applySnapshot(link, linkSnapshot(value.link));
        else {
          link = ArtifactLink.create(linkSnapshot(value.link));
          this.links.push(link);
        }
        const id = `${sessionId}:${value.revision.lineageId}`;
        const snapshot = {
          id,
          sessionId,
          lineage: { id: lineage.id },
          link: { id: link.id },
          selectedRevision: value.revision.metadata.revision,
          latestRevision: value.latestRevision,
          stableRef: value.stableRef,
          exactRef: value.exactRef,
        };
        const existing = this.associations.find((association) => association.id === id);
        if (existing) applySnapshot(existing, snapshot);
        else this.associations.push(ArtifactAssociation.create(snapshot));
      }
    });
  }
}
