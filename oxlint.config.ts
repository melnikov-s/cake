import { defineConfig } from "oxlint";

export default defineConfig({
  ignorePatterns: [
    ".agent/**",
    ".agents/**",
    ".claude/**",
    ".codex/**",
    ".continue/**",
    ".cursor/**",
    ".gemini/**",
    ".opencode/**",
    ".pi/**",
    ".roo/**",
    ".windsurf/**",
    "tools/oxlint/anti-slop/**",
  ],
  jsPlugins: [
    { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
    { name: "r-state-tree", specifier: "r-state-tree/lint" },
  ],
  // Rules that only warn by default must fail too, or nobody fixes what they find.
  options: { denyWarnings: true },
  rules: {
    "r-state-tree/no-computed-mutation": "error",
    "r-state-tree/no-direct-construction": "error",
    "r-state-tree/no-plain-collection-mutation": "error",
    "r-state-tree/no-observable-collection-replacement": "error",
    "r-state-tree/no-discarded-child-read": "error",
    "anti-slop/no-chained-type-assertions": "error",
    "anti-slop/no-conditional-empty-object-spread": "error",
    "anti-slop/no-known-value-widening": "error",
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-object-parameters": "error",
    "anti-slop/no-reflect-apply": "error",
    "anti-slop/no-reflect-get": "error",
    "anti-slop/no-runtime-typeof": ["error", { allowInTypeGuards: true }],
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/no-unknown-returns": "error",
    "anti-slop/no-unknown-type-aliases": "error",
    "anti-slop/no-unsafe-dictionary-type": "error",
    "anti-slop/no-widen-then-assert": "error",
    "anti-slop/require-safety-comment-for-type-assertion": "error",
  },
  overrides: [
    {
      files: ["**/*.{ts,tsx}"],
      rules: {
        "typescript/consistent-type-imports": "error",
        "typescript/no-empty-object-type": ["error", { allowInterfaces: "with-single-extends" }],
      },
    },
    {
      files: ["src/**/*.{ts,tsx}"],
      excludeFiles: ["src/services/pi/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["@earendil-works/pi-*"],
                message: "Pi SDK values belong inside the built-in integration.",
              },
            ],
          },
        ],
      },
    },
    {
      files: ["src/integration-sdk.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["*"],
                message: "The public integration SDK must be a standalone TypeScript file.",
              },
            ],
          },
        ],
      },
    },
    {
      files: [
        "tests/fixtures/scripted-integration.ts",
        "tests/fixtures/queued-integration.ts",
        "tests/fixtures/rich-integration.ts",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["**", "!node:*", "!../../src/integration-sdk"],
                message: "The standalone example may use only node: modules and the public SDK.",
              },
            ],
          },
        ],
      },
    },
    {
      // Raw Pi values terminate in the adapter. Runtime inspection is the
      // boundary mechanism; the rules that keep its Cake-facing outputs typed
      // remain enabled.
      files: ["src/services/pi/runtime/**/*.{ts,tsx}"],
      rules: {
        "anti-slop/no-reflect-get": "off",
        "anti-slop/no-runtime-typeof": "off",
        "anti-slop/no-unknown-parameters": "off",
      },
    },
    {
      // Artifact decoding, IPC, and preload receive untrusted cross-process values.
      // They must accept and inspect unknown input before returning typed data.
      files: [
        "src/contracts/artifacts/artifact-contract.ts",
        "src/ipc/**/*.{ts,tsx}",
        "src/preload/**/*.{ts,tsx}",
      ],
      rules: {
        "anti-slop/no-runtime-typeof": "off",
        "anti-slop/no-unknown-parameters": "off",
      },
    },
    {
      // These decide what may be kept of values that can be anything: thrown errors, span
      // annotations and log data. Nothing upstream can parse them.
      files: [
        "src/services/diagnostics/operation-recorder.ts",
        "src/services/diagnostics/safe-fields.ts",
        "src/utils/safe-error.ts",
      ],
      rules: {
        "anti-slop/no-object-parameters": "off",
        "anti-slop/no-unknown-parameters": "off",
      },
    },
    {
      // Electron smoke tests intentionally probe for properties that must not
      // exist on sandboxed globals.
      files: ["tests/electron/**/*.{ts,tsx}"],
      rules: {
        "anti-slop/no-reflect-get": "off",
        "anti-slop/no-runtime-typeof": "off",
      },
    },
    {
      // CSS Highlights and the Highlight constructor are experimental browser
      // globals that TypeScript's DOM library does not expose consistently.
      files: [
        "src/renderer/app.tsx",
        "src/renderer/components/renderer-error-boundary.tsx",
        "src/renderer/main.ts",
        "src/renderer/plugin-runtime.ts",
      ],
      rules: {
        "anti-slop/no-reflect-get": "off",
        "anti-slop/no-runtime-typeof": "off",
      },
    },
  ],
});
