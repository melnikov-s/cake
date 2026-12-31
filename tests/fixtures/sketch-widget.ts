import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** A drawing area that saves each stroke, and has a tool for the stroke that is not saved yet. */
export const sketchWidget = `import { useState } from "react";
import { useArtifact, useViewTools } from "@cake/artifact-sdk";

const numbers = { type: "array", items: { type: "number" } };

export default function Sketch() {
  const { value, hydrated, read, replace } = useArtifact();
  const [draft, setDraft] = useState(null);
  useViewTools([{
    name: "stroke.read",
    description: "Reads the stroke that the user is drawing, as x, y and pressure.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    outputSchema: { type: "object", required: ["points"], properties: { points: { type: "array", items: numbers } } },
    handler: () => ({ points: draft?.points ?? [] }),
  }]);
  if (!hydrated) return null;
  const sketch = value ?? { title: "", strokes: [] };
  const at = ({ nativeEvent: { offsetX, offsetY, pressure } }) =>
    [Math.round(offsetX), Math.round(offsetY), Math.round(pressure * 100) / 100];
  const save = async () => {
    setDraft(null);
    const latest = await read();
    await replace({ ...latest.value, strokes: [...latest.value.strokes, draft] }, latest.version);
  };
  const strokes = [...sketch.strokes, ...(draft ? [draft] : [])];
  return <main style={{ height: "100%", minHeight: 240, display: "flex", flexDirection: "column" }}>
    <h1>{sketch.title}</h1>
    <output>{String(sketch.strokes.length)} saved</output>
    <svg
      role="img"
      aria-label="Sketch"
      style={{ flex: 1, touchAction: "none", border: "1px solid var(--border)" }}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        setDraft({ pen: event.pointerType, points: [at(event)] });
      }}
      onPointerMove={(event) => {
        const point = at(event);
        setDraft((stroke) => stroke && { ...stroke, points: [...stroke.points, point] });
      }}
      onPointerUp={save}
    >
      {strokes.map(({ points }, index) => <polyline key={index} points={points.map(([x, y]) => x + "," + y).join(" ")} fill="none" stroke="currentColor" strokeWidth="3" />)}
    </svg>
  </main>;
}
`;

export type Sketch = {
  title: string;
  strokes: { pen: string; points: [x: number, y: number, pressure: number][] }[];
};

const example = (id: string, title: string) => ({
  command: "widgets.instantiate",
  input: {
    id,
    title,
    template: "sketch",
    initialState: { title, strokes: [] },
    fallback: { markdown: title },
  },
});
/** The calls that the skill shows to an agent. */
export const sketchExamples = [example("river", "River"), example("bridge", "Bridge")] as const;

/** Writes the widget with instructions, as a skill or a template of Cake's home folder has it. */
export async function writeSketchTemplate(directory: string, source = sketchWidget) {
  await mkdir(join(directory, "assets"), { recursive: true });
  const calls = sketchExamples.map(
    (call) => `\`\`\`json\n${JSON.stringify(call, null, 2)}\n\`\`\`\n`,
  );
  await writeFile(
    join(directory, "SKILL.md"),
    `---\nname: sketch\ndescription: Create a sketch that the user draws in. Load for "sketch X".\n---\n\n# Sketches\n\n${calls.join("\n")}`,
  );
  await writeFile(
    join(directory, "widget.json"),
    JSON.stringify({ language: "react", source: "assets/sketch.tsx" }),
  );
  await writeFile(join(directory, "assets/sketch.tsx"), source);
}
