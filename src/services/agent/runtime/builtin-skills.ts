import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import prototypeUi from "../skills/prototype-ui/SKILL.md?raw";
import prototypeUiWidget from "../skills/prototype-ui/widget.md?raw";

import integrationSdk from "../../../integration-sdk.ts?raw";
import scripted from "../../../../tests/fixtures/scripted-integration.ts?raw";
import queued from "../../../../tests/fixtures/queued-integration.ts?raw";
import rich from "../../../../tests/fixtures/rich-integration.ts?raw";
import richGuide from "../skills/create-integration/rich.md?raw";
import SKILL from "../skills/create-integration/SKILL.md?raw";
import build from "../skills/create-integration/build.md?raw";
import capabilities from "../skills/create-integration/capabilities.md?raw";
import history from "../skills/create-integration/history.md?raw";
import interactive from "../skills/create-integration/interactive.md?raw";
import models from "../skills/create-integration/models.md?raw";
import queue from "../skills/create-integration/queue.md?raw";
import recovery from "../skills/create-integration/recovery.md?raw";
import shared from "../skills/create-integration/shared.md?raw";
import tools from "../skills/create-integration/tools.md?raw";
import voices from "../skills/create-integration/voices.md?raw";
import images from "../skills/create-integration/images.md?raw";
import check from "../skills/create-integration/check.mjs?raw";
import minimal from "../skills/create-integration/minimal.ts?raw";

// Ship the same type contract and examples we exercise against the production loader.
const standalone = (source: string) =>
  source.replace(/from "(?:\.\.\/)+(?:src\/)?integration-sdk"/, 'from "./integration-sdk"');
const bundles = {
  "create-integration": {
    "integration-sdk.ts": integrationSdk,
    "scripted.ts": standalone(scripted),
    "queued.ts": standalone(queued),
    "rich.ts": standalone(rich),
    "rich.md": richGuide,
    "SKILL.md": SKILL,
    "build.md": build,
    "capabilities.md": capabilities,
    "history.md": history,
    "interactive.md": interactive,
    "models.md": models,
    "queue.md": queue,
    "recovery.md": recovery,
    "shared.md": shared,
    "tools.md": tools,
    "voices.md": voices,
    "images.md": images,
    "check.mjs": check,
    "minimal.ts": standalone(minimal),
  },
  "prototype-ui": { "SKILL.md": prototypeUi, "widget.md": prototypeUiWidget },
};

export async function materializeBuiltinSkills(agentDir: string) {
  const revision = createHash("sha256").update(JSON.stringify(bundles)).digest("hex");
  const directory = join(agentDir, "cake-skills", revision);
  await Promise.all(
    Object.entries(bundles).map(async ([name, files]) => {
      const baseDir = join(directory, name);
      await mkdir(baseDir, { recursive: true });
      await Promise.all(
        Object.entries(files).map(([file, content]) => writeFile(join(baseDir, file), content)),
      );
    }),
  );
  return directory;
}
