import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build, type Plugin } from "esbuild";
import type { ElectronApplication } from "@playwright/test";
import {
  streamingMetrics,
  type Sample,
  type StreamingMetric,
} from "../../../scripts/performance/regression";
import type { StreamingRunner } from "./streaming-renderer";
import { rendererFixturePlugin } from "./renderer-fixture-build";

// Count real row bodies separately from virtual list callbacks in production React.
// Only instrument this test bundle; fail closed if a probe point moves.
const probes: Plugin = {
  name: "streaming-work",
  setup(builder) {
    builder.onLoad(
      { filter: /(chat-transcript(-item)?\.tsx|ProjectTodosStore\.ts)$/ },
      async ({ path }) => {
        let contents = await readFile(path, "utf8");
        function count(anchor: string, key: string) {
          if (contents.split(anchor).length !== 2)
            throw Error(`Missing or ambiguous streaming probe: ${anchor}`);
          contents = contents.replace(
            anchor,
            `${anchor}\nif(globalThis.streamWork) globalThis.streamWork[${key}]++;`,
          );
        }
        if (path.endsWith("ProjectTodosStore.ts")) {
          count("function sourceTarget(ref: string) {", "'sourceParses'");
          count("itemsForResult(origin: TodoResultOrigin): readonly ProjectTodo[] {", "'lookups'");
        } else if (path.endsWith("chat-transcript-item.tsx"))
          count("}: ChatTranscriptItemProps) {", "item.id==='live'?'liveRows':'historicalRows'");
        else count("const { key, item, index, section } = row;", "'callbacks'");
        return { contents, loader: path.endsWith(".tsx") ? "tsx" : "ts" };
      },
    );
  },
};

export async function measureStreaming(
  application: ElectronApplication,
  dir: string,
  count: number,
  metrics: Record<StreamingMetric, Sample[]>,
) {
  await build({
    entryPoints: [join(import.meta.dirname, "streaming-renderer.tsx")],
    outfile: join(dir, "stream.js"),
    bundle: true,
    platform: "browser",
    format: "esm",
    jsx: "automatic",
    target: "es2022",
    minify: true,
    keepNames: true,
    loader: { ".css": "empty", ".svg": "text", ".png": "dataurl" },
    plugins: [rendererFixturePlugin, probes],
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env.DEV": "false" },
  });
  const assets = resolve("out/renderer/assets");
  const css = (await readdir(assets)).find(
    (name) => name.startsWith("index-") && name.endsWith(".css"),
  );
  if (!css) throw Error("Missing slim renderer CSS");
  const html = join(dir, "stream.html");
  await writeFile(
    html,
    `<!doctype html><html><head><link rel="stylesheet" href="${pathToFileURL(join(assets, css))}"></head><body><div id="root" style="height:760px"></div><script type="module" src="stream.js"></script></body></html>`,
  );
  for (const metric of streamingMetrics) {
    const opened = application.waitForEvent("window");
    await application.evaluate(
      async ({ BrowserWindow }, { html, metric }) => {
        const window = new BrowserWindow({
          show: false,
          focusable: false,
          width: 940,
          height: 780,
          webPreferences: { sandbox: true, backgroundThrottling: false },
        });
        await window.loadFile(html, { query: { metric } });
      },
      { html, metric },
    );
    const page = await opened;
    try {
      metrics[metric] = await page.evaluate(
        (n) => (Reflect.get(globalThis, "runStreaming") as StreamingRunner)(n),
        count,
      );
    } finally {
      await page.close();
    }
  }
}
