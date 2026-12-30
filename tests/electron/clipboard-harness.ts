import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import type { ElectronApplication } from "@playwright/test";
import type { ClipboardItem } from "electron";

/**
 * Runs `work` while no other test on this computer uses the clipboard, then puts back what the
 * user had there. macOS has one clipboard for all applications, so every test that copies, cuts
 * or pastes for real needs this. Keep `work` to the copy and the check of its result.
 */
export async function withSystemClipboard<Result>(
  application: ElectronApplication,
  work: () => Promise<Result>,
): Promise<Result> {
  // SQLite releases the lock when a killed test worker exits.
  const lock = new DatabaseSync(
    join("/tmp", `cake-electron-clipboard-${process.getuid!()}.sqlite`),
  );
  try {
    for (;;) {
      try {
        lock.exec("BEGIN EXCLUSIVE");
        break;
      } catch (error) {
        if (!/locked|busy/i.test(String(error))) throw error;
        // test-time: process — Acquire the cross-process SQLite lock on the system clipboard.
        await delay(20);
      }
    }
    await saveClipboardSnapshot(application, "previousClipboard");
    try {
      return await work();
    } finally {
      await restoreClipboardSnapshot(application, "previousClipboard");
    }
  } finally {
    lock.close();
  }
}

function saveClipboardSnapshot(application: ElectronApplication, key: string) {
  return application.evaluate(async ({ clipboard, ClipboardItem }, key) => {
    // Read-side ClipboardItems cannot be written back. Materialize every original
    // format before a test changes the system clipboard, including custom formats.
    // An empty clipboard reads as one item without formats.
    const items = (await clipboard.read()).filter((item) => item.types.length > 0);
    const snapshot = await Promise.all(
      items.map(
        async (item) =>
          new ClipboardItem(
            Object.fromEntries(
              await Promise.all(item.types.map(async (type) => [type, await item.getType(type)])),
            ),
          ),
      ),
    );
    Reflect.set(globalThis, key, snapshot);
  }, key);
}

function restoreClipboardSnapshot(application: ElectronApplication, key: string) {
  return application.evaluate(async ({ clipboard }, key) => {
    const snapshot = Reflect.get(globalThis, key) as ClipboardItem[] | undefined;
    if (!snapshot) throw new Error("No saved clipboard snapshot");
    if (snapshot.length) await clipboard.write(snapshot);
    else clipboard.clear();
    Reflect.deleteProperty(globalThis, key);
  }, key);
}

export function readClipboardImage(application: ElectronApplication) {
  return application.evaluate(async ({ clipboard, nativeImage }) => {
    const item = (await clipboard.read()).find((item) => item.types.includes("image/png"));
    if (!item) throw new Error("No PNG image on the clipboard");
    const png = await item.getType("image/png");
    const image = nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer()));
    return {
      size: image.getSize(),
      pixels: image.toBitmap().toString("base64"),
      data: image.toPNG().toString("base64"),
      text: await clipboard.readText(),
    };
  });
}
