/* global console, process */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir, realpath, rename, utimes, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

const checkout = resolve(import.meta.dirname, "..");

/** An icon file with one 1024 px PNG, which macOS scales down. */
function icns(png) {
  const header = Buffer.alloc(16);
  header.write("icns", 0, "latin1");
  header.writeUInt32BE(png.length + 16, 4);
  header.write("ic10", 8, "latin1");
  header.writeUInt32BE(png.length + 8, 12);
  return Buffer.concat([header, png]);
}

/** Never writes into the old file: pnpm may share its content with other projects. */
async function replaceFile(path, content) {
  const temporary = `${path}.${randomUUID()}`;
  await writeFile(temporary, content);
  await rename(temporary, path);
}

/**
 * Gives the Electron in a checkout's `node_modules` Cake's name and icon. macOS takes what it shows
 * in the menu bar, the Dock and Activity Monitor from the application bundle, not from
 * `app.setName`.
 *
 * Permissions such as the microphone belong to the bundle identifier and the hash of the signed
 * executable. Electron's own signature does not cover Info.plist. So leave the identifier and the
 * executable alone and don't sign the bundle again, or macOS asks for every permission again.
 *
 * Cake also runs without its name, so a failure is only reported.
 * @param {string} [root]
 */
export async function nameElectron(root = checkout) {
  try {
    const modules = await realpath(join(root, "node_modules"));
    const electron = await realpath(join(modules, "electron"));
    const inside = relative(modules, electron);
    // pnpm's global virtual store has one Electron for every project.
    if (inside.startsWith("..") || isAbsolute(inside)) return;
    const bundle = join(electron, "dist", "Electron.app");
    if (!existsSync(bundle)) return;

    const contents = join(bundle, "Contents");
    const icon = join(contents, "Resources", "cake.icns");
    if (!existsSync(icon))
      await replaceFile(icon, icns(await readFile(join(checkout, "src", "assets", "cake.png"))));
    const frameworks = join(contents, "Frameworks");
    const helpers = (await readdir(frameworks)).filter((name) => name.endsWith(".app"));
    let changed = false;
    for (const directory of [
      ...helpers.map((name) => join(frameworks, name, "Contents")),
      contents,
    ]) {
      const path = join(directory, "Info.plist");
      const current = await readFile(path, "utf8");
      const named = current
        .replace(/(<key>CFBundle(?:Display)?Name<\/key>\s*<string>)Electron\b/g, "$1Cake")
        .replace(/(<key>CFBundleIconFile<\/key>\s*<string>)electron\.icns/, "$1cake.icns");
      if (named === current) continue;
      await replaceFile(path, named);
      changed = true;
    }
    // macOS remembers a bundle it has seen until the bundle's own date changes.
    if (changed) await utimes(bundle, new Date(), new Date());
  } catch (error) {
    console.warn(`[cake] Electron keeps its own name in the menu bar: ${error?.message ?? error}`);
  }
}

if (process.argv[1] === import.meta.filename) await nameElectron();
