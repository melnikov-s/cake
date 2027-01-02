import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, type Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WidgetBrowserOutput } from "../../../../src/contracts/widgets/widget-browser-output";
import { openedWidgetDocument } from "../../../../src/services/widgets/inline-widget-document-registry";
import { compileInlineWidget } from "../../../../src/services/widgets/inline-widget-service";
import { widgetSdkVersion } from "../../../../src/services/widgets/widget-sdk";
import {
  WidgetBrowserOutputs,
  type WidgetBrowserOutputsService,
} from "../../../../src/services/widgets/WidgetBrowserOutputs";
import { makeWidgetBrowserOutputsLive } from "../../../../src/services/widgets/WidgetBrowserOutputsLive";
import { restoreSavedWidget, savedWidgets } from "../../../fixtures/saved-widgets";

/** The SDK of another version of Cake, made by changing the source of this one. */
const sdk = vi.hoisted(() => ({ edit: (source: string) => source }));
vi.mock("../../../../src/services/widgets/widget-sdk", async (original) => {
  const actual = await original<typeof import("../../../../src/services/widgets/widget-sdk")>();
  return {
    ...actual,
    get widgetSdkBridge() {
      return sdk.edit(actual.widgetSdkBridge);
    },
    get widgetSdkReactBridge() {
      return sdk.edit(actual.widgetSdkReactBridge);
    },
  };
});

interface WidgetWindow extends Window {
  ResizeObserver: unknown;
}
// SAFETY: jsdom's documented public constructor; the package has no installed declarations.
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html: string,
    options: { runScripts: "dangerously"; beforeParse(window: WidgetWindow): void },
  ) => { window: WidgetWindow };
};

let root: string;
const windows: WidgetWindow[] = [];
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cake-widget-sdk-"));
});
afterEach(async () => {
  sdk.edit = (source) => source;
  for (const window of windows.splice(0)) window.close();
  await rm(root, { recursive: true, force: true });
});

const outputs = <A, E>(use: (service: WidgetBrowserOutputsService) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.flatMap(WidgetBrowserOutputs, use).pipe(
      Effect.provide(makeWidgetBrowserOutputsLive(root)),
    ),
  );
const save = async (language: "html" | "react", source: string) => {
  const compiled = await compileInlineWidget(language, source, "artifact");
  return outputs((service) => service.retain(compiled));
};
const documentOf = async (browser: WidgetBrowserOutput) =>
  openedWidgetDocument(await outputs((service) => service.open(browser)));

/** The page of a widget, with what it sends to Cake. */
async function open(browser: WidgetBrowserOutput) {
  const sent: Array<{ type: string; value: Schema.Json }> = [];
  const { window } = new JSDOM(await documentOf(browser), {
    runScripts: "dangerously",
    beforeParse(page) {
      page.postMessage = (message: (typeof sent)[number]) => void sent.push(message);
      page.ResizeObserver = class {
        observe() {}
        disconnect() {}
      };
    },
  });
  windows.push(window);
  return { window, sent };
}

const speaker = `import { useSpeech } from "@cake/artifact-sdk";
  export default function Speaker() { return <p>{useSpeech().status}</p>; }`;

describe("the SDK of a saved widget", () => {
  it("is not in the saved files, and its version is in the revision", async () => {
    for (const [language, source] of [
      ["html", "<p>Plan</p>"],
      ["react", speaker],
    ] as const) {
      const browser = await save(language, source);
      expect(browser.sdk).toBe(widgetSdkVersion);
      const saved = await readFile(join(root, browser.digest, "document.html"), "utf8");
      for (const ownedByCake of ["cake-inline-widget", "cake-artifact-host", "artifact-state-read"])
        expect(saved).not.toContain(ownedByCake);
    }
  });

  it("does not make the saved files depend on the version of the SDK", async () => {
    const before = await save("react", speaker);
    sdk.edit = (source) => `${source}\n/* fixed */`;
    expect(await save("react", speaker)).toEqual(before);
  });

  it.each(savedWidgets)("is replaced once and completely in %s", async (name) => {
    const browser = await restoreSavedWidget(root, name);
    const path = join(root, browser.digest, "document.html");
    const before = await readFile(path, "utf8");
    sdk.edit = (source) => source.replace("globalThis.cake = ", "globalThis.fixed = true;\n$&");
    const document = await documentOf(browser);
    expect(document.match(/globalThis\.fixed = true/g)).toHaveLength(1);
    expect(document.match(/const stateListeners = /g)).toHaveLength(1);
    // All that the widget itself contains is still there.
    const body = (html: string) => html.slice(html.indexOf("</head>"));
    expect(body(document)).toBe(body(before));
    expect(await readFile(path, "utf8")).toBe(before);
    const { window } = await open(browser);
    expect(Reflect.get(window, "fixed")).toBe(true);
  });

  it("brings fixed hooks to a React widget that was saved before the fix", async () => {
    const browser = await save("react", speaker);
    sdk.edit = (source) =>
      source.replace("{ ...snapshot, speak:", '{ ...snapshot, status: "fixed", speak:');
    const { window } = await open(browser);
    await vi.waitFor(() => expect(window.document.querySelector("p")?.textContent).toBe("fixed"));
  });

  it("runs before the widget, which can't take its place or pass for an old one", async () => {
    const fake = `<html><head><script>
(() => {
  const token = "__CAKE_WIDGET_TOKEN__";
  globalThis.__cakeArtifactBridge = {};
})();
</script></head>`;
    const browser = await save(
      "html",
      `<!doctype html>${fake}<body><script>globalThis.first = typeof cakeArtifact.read;</script></body></html>`,
    );
    const document = await documentOf(browser);
    expect(document.indexOf("globalThis.cakeArtifact = ")).toBeLessThan(
      document.indexOf("globalThis.__cakeArtifactBridge = {}"),
    );
    const { window } = await open(browser);
    expect(Reflect.get(window, "first")).toBe("function");
  });
});

describe("a widget from a newer Cake", () => {
  it("runs with this SDK, and names what is missing only when the widget needs it", async () => {
    const source = `import { useArtifactState, useSpeech } from "@cake/artifact-sdk";
      export default function Widget() {
        useArtifactState(0);
        try { useSpeech(); } catch (error) { return <p>{error.message}</p>; }
      }`;
    const browser = await save("react", source);
    sdk.edit = (text) => text.replace(", useSpeech };", " };");
    const { window } = await open({ ...browser, sdk: widgetSdkVersion + 1 });
    await vi.waitFor(() =>
      expect(window.document.querySelector("p")?.textContent).toBe(
        "This widget needs a newer version of Cake, which has useSpeech.",
      ),
    );
  });

  it("says so if its files have a newer format", async () => {
    const manifest = JSON.stringify({ version: 3, somethingNew: true });
    const digest = createHash("sha256").update(manifest).digest("hex");
    await mkdir(join(root, digest));
    await writeFile(join(root, digest, "manifest.json"), manifest);
    await expect(outputs((service) => service.open({ digest }))).rejects.toThrow(
      "This widget was saved by a newer version of Cake. Update Cake to open it.",
    );
  });
});

it("leaves a saved widget alone if Cake's script is not where the compiler puts it", async () => {
  const document = "<html><head><script>globalThis.own = true;</script></head><p>Own</p></html>";
  const documentDigest = createHash("sha256").update(document).digest("hex");
  const manifest = JSON.stringify({ version: 1, documentDigest, assets: [] });
  const digest = createHash("sha256").update(manifest).digest("hex");
  await mkdir(join(root, digest));
  await writeFile(join(root, digest, "manifest.json"), manifest);
  await writeFile(join(root, digest, "document.html"), document);
  const { window } = await open({ digest });
  expect(Reflect.get(window, "own")).toBe(true);
  expect(Reflect.get(window, "cakeArtifact")).toBeUndefined();
});
