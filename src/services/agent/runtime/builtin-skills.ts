import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import prototypeUi from "../skills/prototype-ui/SKILL.md?raw";
import prototypeUiWidget from "../skills/prototype-ui/widget.md?raw";

const bundles = {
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
