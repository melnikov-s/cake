import type { ArtifactRevisionMetadata } from "../../contracts/artifacts/artifact-lineage";

type ArtifactLineageKind = ArtifactRevisionMetadata["kind"];

/** One name per artifact kind, shared by the library, its filter and artifact details. */
export const artifactKindLabels = {
  markdown: "Markdown",
  table: "Table",
  diagram: "Diagram",
  widget: "Widget",
  html: "HTML",
  file: "File",
  media: "Media",
  diff: "Diff",
  "message-board": "Workboard",
  architecture: "Architecture",
} satisfies Record<ArtifactLineageKind, string>;

const knownKindLabels = new Map<string, string>(Object.entries(artifactKindLabels));

/** Projected kinds are plain strings, so one from a newer Cake keeps its own name. */
export const artifactKindLabel = (kind: string): string => knownKindLabels.get(kind) ?? kind;
