import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const pattern = "tests/app/**/*.test.{ts,tsx}";

// These calls replace or reload modules. In a shared worker they would miss modules
// that an earlier file loaded, and leave their replacements for the next file.
const replacesModules = /\bvi\s*\.\s*(mock|doMock|unmock|doUnmock|resetModules)\s*\(/;
// The syntax highlighter keeps the first Worker it creates, so a fake one would serve
// every later file.
const replacesWorker = /\bstubGlobal\(\s*"Worker"|\binstallMarkdownWorker\(/;
const usesDom = /@vitest-environment\s+jsdom/;

/** Whether a test file needs a worker, and so loaded modules, of its own. */
export function needsOwnWorker(file: string) {
  const source = readFileSync(resolve(root, file), "utf8");
  return replacesModules.test(source) || replacesWorker.test(source);
}

/** A shared worker keeps a few megabytes from every DOM file. Each group gets new workers. */
const filesPerGroup = 100;

const isolated: string[] = [];
const dom: string[] = [];
const node: string[] = [];
for (const file of globSync(pattern, { cwd: root }).sort()) {
  if (needsOwnWorker(file)) isolated.push(file);
  else if (usesDom.test(readFileSync(resolve(root, file), "utf8"))) dom.push(file);
  else node.push(file);
}

function sharedWorkerProjects(name: string, files: string[]) {
  return Array.from({ length: Math.ceil(files.length / filesPerGroup) }, (_, group) => ({
    extends: true as const,
    test: {
      name: `${name}-${group + 1}`,
      include: files.slice(group * filesPerGroup, (group + 1) * filesPerGroup),
      isolate: false,
    },
  }));
}

/**
 * Loading modules takes longer than most unit tests, so files share a worker and
 * its loaded modules unless a pattern above matches. The split by environment
 * matters too: a worker is reused only while the environment stays the same.
 */
export const unitTestProjects = [
  ...sharedWorkerProjects("node", node),
  ...sharedWorkerProjects("dom", dom),
  { extends: true as const, test: { name: "isolated", include: isolated } },
];
