const box = (id: string, text: string, x: number, y: number, backgroundColor: string) => ({
  type: "rectangle",
  id,
  x,
  y,
  width: 200,
  height: 90,
  backgroundColor,
  fillStyle: "solid",
  roundness: { type: 3 },
  label: { text },
});
const arrow = (start: string, end: string, x: number, y: number, width: number, height = 0) => ({
  type: "arrow",
  x,
  y,
  width,
  height,
  start: { id: start },
  end: { id: end },
});

/** A saved Excalidraw drawing as an agent creates it. */
export const drawingState = {
  type: "excalidraw",
  version: 2,
  source: "artifact",
  skeleton: [
    box("client", "Client", 0, 0, "#d0ebff"),
    box("api", "API", 340, 0, "#fff3bf"),
    box("store", "Database", 340, 220, "#d3f9d8"),
    arrow("client", "api", 205, 45, 130),
    arrow("api", "store", 440, 95, 1, 120),
  ],
  appState: { viewBackgroundColor: "#ffffff" },
  files: {},
};
