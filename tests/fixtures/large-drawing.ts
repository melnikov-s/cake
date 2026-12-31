const words = ["Order service", "Billing", "Queue", "Mobile app", "Database", "Report"];
const id = (index: number) => `el-${String(index).padStart(3, "0")}-${(index * 7919).toString(36)}`;

function element(index: number) {
  const type = (["rectangle", "text", "arrow"] as const)[index % 3]!;
  const text = `${words[index % words.length]} ${index}`;
  return {
    id: id(index),
    type,
    x: (index % 12) * 220 + 0.5,
    y: Math.floor(index / 12) * 160,
    width: 180,
    height: 72,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: index % 2 ? "transparent" : "#a5d8ff",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: `a${index.toString(36)}`,
    roundness: type === "rectangle" ? { type: 3 } : null,
    seed: 100_000 + index,
    version: 12,
    isDeleted: false,
    boundElements: type === "rectangle" ? [{ id: id(index + 1), type: "text" }] : null,
    link: null,
    locked: false,
    ...(type === "text"
      ? {
          text,
          originalText: text,
          fontSize: 20,
          fontFamily: 5,
          textAlign: "center",
          verticalAlign: "middle",
          containerId: id(index - 1),
          autoResize: true,
          lineHeight: 1.25,
        }
      : null),
    ...(type === "arrow"
      ? {
          points: [
            [0, 0],
            [40.25, 88.5],
          ],
          startBinding: { elementId: id(index - 2), focus: 0.1, gap: 4 },
          endBinding: { elementId: id(index + 1), focus: -0.1, gap: 4 },
          startArrowhead: null,
          endArrowhead: "arrow",
          elbowed: false,
        }
      : null),
  };
}

/** The saved state of an Excalidraw board of the size that agents could not read at once. */
export const largeDrawing = () => ({
  type: "excalidraw-board",
  version: 1,
  elements: Array.from({ length: 122 }, (_, index) => element(index)),
  files: {},
  appState: { viewBackgroundColor: "#ffffff", theme: "light" },
  fitToView: true,
  savedVersion: 2,
});
