import { widgetThemeColorTokens } from "../../utils/widget-theme";
import { dirname } from "node:path";
import { TextEncoder } from "node:util";
import { fileURLToPath } from "node:url";
import { build, type Message, type Plugin } from "esbuild";
import { readPrototypeSource, prototypeModuleSpecifier } from "./prototype-source";
import {
  widgetPackageResolver,
  type WidgetBrowserAsset,
  type WidgetCompileOptions,
} from "./widget-package-resolver";

export type InlineWidgetLanguage = "html" | "react";

export interface CompiledInlineWidgetDocument {
  /** Without Cake's own scripts, which it gets when it is published. */
  document: string;
  token: string;
  /** What the widget may ask Cake for. Absent if the document needs no connection, or has its own. */
  capability?: InlineWidgetCapability;
  assets?: ReadonlyArray<WidgetBrowserAsset>;
  /** Set for saved output: the same bytes every time it is opened, with a placeholder as token. */
  output?: {
    readonly digest: string;
    readonly document: Uint8Array;
    /** Set if Cake's script of that time is inside, which the current one replaces. */
    readonly savedRuntime?: SavedRuntime;
  };
}

import type { InlineWidgetCapability } from "../../contracts/widgets/inline-widget-contract";
import type { SavedRuntime } from "./inline-widget-frame-document";
import { widgetSdkModule } from "./widget-sdk";

const cakeModuleResolveDirectory = dirname(fileURLToPath(import.meta.url));

const maximumSourceBytes = 1_048_576;

function diagnostics(messages: Message[]) {
  return messages.map((message) => {
    const location = message.location
      ? `${message.location.line}:${message.location.column + 1} `
      : "";
    return `${location}${message.text}`;
  });
}

function documentShell(body: string, capability: InlineWidgetCapability, scrollbarStyles: string) {
  // System-color defaults keep standalone review captures readable without
  // inventing a second Cake palette; the host overrides these before paint.
  const defaults = widgetThemeColorTokens
    .map((name) => {
      const value =
        name.endsWith("foreground") || name === "foreground"
          ? "CanvasText"
          : ["border", "input"].includes(name)
            ? "GrayText"
            : [
                  "accent",
                  "ring",
                  "primary",
                  "success",
                  "warning",
                  "attention",
                  "destructive",
                ].includes(name)
              ? "Highlight"
              : "Canvas";
      return `--${name}:${value}`;
    })
    .join(";");
  // Generated documents cannot inherit CSS across their opaque origin. These base
  // element rules consume the host's live tokens, never a second hardcoded palette.
  const sizing = capability === "request" ? "content" : "viewport";
  return `<!doctype html><html data-sizing="${sizing}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>:root{${defaults};--font-sans:system-ui,sans-serif;--font-mono:monospace}html{color-scheme:light dark;font:14px/1.5 var(--font-sans,system-ui),sans-serif;background:transparent}body{min-width:0;margin:0;padding:16px;overflow:auto;color:var(--foreground,CanvasText);background:var(--background,Canvas)}html[data-presentation="inline"] body{padding:0;background:transparent}html[data-sizing="viewport"],html[data-sizing="viewport"] body,html[data-sizing="viewport"] #cake-widget-root{height:100%;min-height:0}code,pre,kbd{font-family:var(--font-mono,monospace)}*,*::before,*::after{box-sizing:border-box}body>*{max-width:100%}#cake-widget-root{min-width:0;max-width:100%}:where(h1,h2,h3,h4,h5,h6,p,span,a,button,label,legend,th,td){overflow-wrap:anywhere}img,svg,video,canvas{max-width:100%;height:auto}button,input,select,textarea{max-width:100%;font:inherit}</style><style>${scrollbarStyles}</style></head><body>${body}</body></html>`;
}

function widgetModulePlugin(source: string): Plugin {
  const prototype = readPrototypeSource(source);
  const modules = new Map(
    prototype
      ? [prototype.chooser, ...prototype.options, ...prototype.shared].map((module) => [
          prototypeModuleSpecifier(module.id),
          module.source,
        ])
      : [],
  );
  return {
    name: "cake-inline-widget",
    setup(builder) {
      builder.onResolve({ filter: /^cake:inline-widget$/ }, () => ({
        path: "widget.tsx",
        namespace: "cake-widget",
      }));
      builder.onResolve({ filter: /^@cake\/artifact-sdk$/ }, () => ({
        path: "artifact-sdk.ts",
        namespace: "cake-artifact-sdk",
      }));
      builder.onLoad({ filter: /.*/, namespace: "cake-artifact-sdk" }, () => ({
        loader: "ts",
        contents: widgetSdkModule,
        resolveDir: cakeModuleResolveDirectory,
      }));
      builder.onResolve({ filter: /^cake:prototype\// }, ({ path }) => {
        if (!modules.has(path)) throw new Error(`Missing prototype source module: ${path}`);
        return { path, namespace: "cake-prototype" };
      });
      builder.onLoad({ filter: /.*/, namespace: "cake-prototype" }, ({ path }) => ({
        contents: modules.get(path),
        loader: "tsx",
        resolveDir: process.cwd(),
      }));
      builder.onLoad({ filter: /.*/, namespace: "cake-widget" }, () => ({
        contents: prototype ? prototype.chooser.source : source,
        loader: "tsx",
        resolveDir: process.cwd(),
      }));
    },
  };
}

export async function compileInlineWidget(
  language: InlineWidgetLanguage,
  source: string,
  capability: InlineWidgetCapability = "display",
  options: WidgetCompileOptions & { scrollbarStyles?: string } = {},
): Promise<CompiledInlineWidgetDocument> {
  if (new TextEncoder().encode(source).byteLength > maximumSourceBytes)
    throw new Error("Inline widget source exceeds the 1 MB limit");
  const token = crypto.randomUUID();
  // Native fixture runners supply the same stylesheet without requiring Vite raw-import hooks.
  const scrollbarStyles =
    options.scrollbarStyles ?? (await import("../../utils/scrollbars.css?raw")).default;
  if (language === "html")
    return { token, capability, document: documentShell(source, capability, scrollbarStyles) };

  const packages = await widgetPackageResolver(options, token);
  // See the virtual widget SDK above: avoid host import rewriting inside this source.
  const entry = [
    'import React from "react";',
    'import { createRoot } from "react-dom/client";',
    'import Widget from "cake:inline-widget";',
    'const host = document.getElementById("cake-widget-root");',
    'if (typeof Widget !== "function") throw new Error("A cake-react widget must default-export one React component");',
    `createRoot(host).render(React.createElement(Widget, ${capability === "request" ? "globalThis.cakeRequest" : "undefined"}));`,
  ].join("\n");
  if (capability !== "artifact" && source.includes("@cake/artifact-sdk"))
    throw new Error("@cake/artifact-sdk is available only to artifact widgets");
  const widgetModules = widgetModulePlugin(source);
  const result = await build({
    stdin: {
      contents: entry,
      loader: "tsx",
      resolveDir: process.cwd(),
      sourcefile: "cake-widget-entry.tsx",
    },
    bundle: true,
    minify: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    plugins: [packages.plugin, widgetModules],
    outfile: "widget.js",
    conditions: ["browser", "production"],
    define: { "process.env.NODE_ENV": '"production"' },
    loader: {
      ".png": "dataurl",
      ".jpg": "dataurl",
      ".jpeg": "dataurl",
      ".gif": "dataurl",
      ".svg": "dataurl",
      ".webp": "dataurl",
      ".woff": "dataurl",
      ".woff2": "dataurl",
      ".ttf": "dataurl",
      ".otf": "dataurl",
    },
    logLevel: "silent",
  }).catch((error: unknown) => {
    const messages = isBuildFailure(error)
      ? diagnostics(error.errors)
      : [error instanceof Error ? error.message : String(error)];
    throw new Error(messages.join("\n"));
  });
  const javascript = result.outputFiles.find((file) => file.path.endsWith(".js"))?.text;
  const css = result.outputFiles.find((file) => file.path.endsWith(".css"))?.text ?? "";
  if (!javascript) throw new Error("Cake did not produce an inline React widget bundle");
  return {
    token,
    capability,
    assets: packages.assets,
    document: documentShell(
      `<style>${css.replaceAll("</style", "<\\/style")}</style><div id="cake-widget-root"></div><script>${javascript.replaceAll("</script", "<\\/script")}</script>`,
      capability,
      scrollbarStyles,
    ),
  };
}

interface InlineWidgetBuildFailure {
  errors: Message[];
}

function isBuildFailure(error: unknown): error is InlineWidgetBuildFailure {
  return (
    typeof error === "object" && error !== null && "errors" in error && Array.isArray(error.errors)
  );
}
