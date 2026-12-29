import { link, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { nameElectron } from "../../scripts/name-electron.mjs";

const plist = (name: string, more = "") => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
	<key>CFBundleExecutable</key>
	<string>${name}</string>
	<key>CFBundleIdentifier</key>
	<string>com.github.Electron</string>
	<key>CFBundleName</key>
	<string>${name}</string>${more}
</dict>
</plist>
`;
const main = plist(
  "Electron",
  `
	<key>CFBundleDisplayName</key>
	<string>Electron</string>
	<key>CFBundleIconFile</key>
	<string>electron.icns</string>`,
);

/** A checkout whose Electron pnpm linked from its store, where another project uses it too. */
async function install(electron = "node_modules/.pnpm/electron@1/node_modules/electron") {
  const root = await mkdtemp(join(tmpdir(), "cake-name-electron-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const checkout = join(root, "checkout");
  const store = join(root, "store");
  const contents = join(checkout, electron, "dist", "Electron.app", "Contents");
  const files = {
    "Info.plist": main,
    "MacOS/Electron": "signed executable",
    "Resources/electron.icns": "icon",
    "Frameworks/Electron Helper (GPU).app/Contents/Info.plist": plist("Electron Helper (GPU)"),
  };
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(store, name)), { recursive: true });
    await mkdir(dirname(join(contents, name)), { recursive: true });
    await writeFile(join(store, name), content);
    await link(join(store, name), join(contents, name));
  }
  await mkdir(join(checkout, "node_modules"), { recursive: true });
  await symlink(join(checkout, electron), join(checkout, "node_modules", "electron"));
  const read = (from: string) =>
    Promise.all(Object.keys(files).map((name) => readFile(join(from, name), "utf8")));
  return { checkout, contents, original: Object.values(files), read, store };
}

it("names Electron after Cake, but keeps what macOS permissions belong to", async () => {
  const { checkout, contents, original, read, store } = await install();
  await nameElectron(checkout);
  const [info, executable, , helper] = await read(contents);
  expect(info).toBe(
    main
      .replace(/(Name<\/key>\s*<string>)Electron/g, "$1Cake")
      .replace("electron.icns", "cake.icns"),
  );
  expect(info).toContain("<string>com.github.Electron</string>");
  expect(executable).toBe("signed executable");
  expect(helper).toContain("<string>Cake Helper (GPU)</string>");
  const icon = await readFile(join(contents, "Resources", "cake.icns"));
  expect(icon.toString("latin1", 0, 4)).toBe("icns");
  expect(icon.readUInt32BE(4)).toBe(icon.length);
  // The other project's files.
  expect(await read(store)).toEqual(original);

  const { ino } = await stat(join(contents, "Info.plist"));
  await nameElectron(checkout);
  expect((await stat(join(contents, "Info.plist"))).ino).toBe(ino);
});

it("leaves an Electron alone that lies outside the checkout's dependencies", async () => {
  const { checkout, contents, original, read } = await install("../global-store/electron");
  await nameElectron(checkout);
  expect(await read(contents)).toEqual(original);
});

it("does not stop an installation or a start when it cannot name Electron", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  await nameElectron(join(tmpdir(), "cake-without-dependencies"));
  expect(warn).toHaveBeenCalledOnce();
});
