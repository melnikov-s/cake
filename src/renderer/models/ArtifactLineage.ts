import { Model, child, id, observable } from "r-state-tree";
import { ArtifactRevision } from "./ArtifactRevision";

export class ArtifactLineage extends Model {
  @id id = "";
  createdAt = "";
  latestRevision = 1;
  title: string | undefined;
  description: string | undefined;
  global = false;
  stableRef = "";
  @child(ArtifactRevision) revisions: ArtifactRevision[] = observable([]);

  revision(number: number) {
    return this.revisions.find((revision) => revision.revision === number);
  }

  get latest() {
    return this.revision(this.latestRevision);
  }

  /** The revision that a card for this one shows. An update in place takes over older cards. */
  shownRevision(number: number) {
    const from = this.latest?.replacesFromRevision;
    return from !== undefined && number >= from ? this.latestRevision : number;
  }
}
