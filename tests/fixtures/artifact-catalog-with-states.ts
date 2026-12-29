const date = "2026-01-01T00:00:00.000Z";
const day = 24 * 60 * 60 * 1000;

/** A pencil drawing whose erased strokes were never dropped. */
const drawing = (strokes: number, erased: number) => ({
  type: "excalidraw",
  version: 2,
  source: "artifact",
  appState: { viewBackgroundColor: "#ffffff", gridSize: 20, gridModeEnabled: false },
  files: {},
  elements: Array.from({ length: strokes }, (_, index) => ({
    id: `stroke-${index}`,
    type: "freedraw",
    x: index * 7.25,
    y: index * 3.5,
    width: 120.5,
    height: 64.25,
    strokeColor: "#1e1e1e",
    strokeWidth: 2,
    seed: index + 1,
    version: 40,
    versionNonce: index + 1,
    index: `a${index}`,
    isDeleted: index < erased,
    updated: Date.parse(date) + index * day,
    points: Array.from({ length: 36 }, (_, point) => [(point * 7) / 3, (point * 11) / 9]),
    pressures: [],
    simulatePressure: false,
  })),
});

/** The size of a catalog that has been in use for months: 228 artifacts, 273 links and 24 states,
 * in the format before states had their own files. */
export function catalogWithInlineStates() {
  const ids = Array.from({ length: 228 }, (_, index) => `artifact-${index}`);
  const lineages = ids.map((id, index) => ({
    id,
    global: index % 10 === 0,
    createdAt: date,
    latestRevision: 3,
    revisions: Array.from({ length: 3 }, (_, revision) => ({
      revision: revision + 1,
      digest: "a".repeat(64),
      kind: index < 60 ? "widget" : "markdown",
      title: `Artifact ${index}`,
      description: "What this artifact shows and what it is used for.",
      publishedAt: date,
      publishedBySessionId: "00000000-0000-4000-8000-000000000000",
      workingDirectory: "/Users/someone/dev/.cake-worktrees/some-branch-name",
    })),
  }));
  const links = Array.from({ length: 273 }, (_, index) => ({
    lineageId: ids[index % ids.length]!,
    target: { type: "session", sessionId: `session-${index}` },
    selection: { mode: "follow-latest" },
    createdAt: date,
  }));
  const states = Array.from({ length: 24 }, (_, index) => ({
    lineageId: ids[index]!,
    version: index + 1,
    value:
      index === 0
        ? drawing(195, 174)
        : index === 1
          ? { transcript: Array.from({ length: 825 }, () => "w".repeat(997)) }
          : { title: `State ${index}`, done: false },
  }));
  return { version: 5, data: { lineages, links, states } };
}
