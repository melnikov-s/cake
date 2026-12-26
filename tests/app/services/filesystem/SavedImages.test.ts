import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readdir, readFile, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it } from "vitest";
import { makeSavedImagesLive, SavedImages } from "../../../../src/services/filesystem/SavedImages";

let root: string;
let checkout: string;
let saved: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "cake-saved-images-"));
  checkout = join(root, "checkout");
  saved = join(root, "state", "saved-images");
  await mkdir(checkout);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const withImages = <A, E>(
  use: (images: SavedImages["Service"]) => Effect.Effect<A, E>,
  limit?: number,
) =>
  Effect.runPromise(
    Effect.flatMap(SavedImages, use).pipe(Effect.provide(makeSavedImagesLive(saved, limit))),
  );
const save = (paths: readonly string[], limit?: number) =>
  withImages((images) => images.saveFrom(checkout, paths), limit);
const copyOf = (path: string) => withImages((images) => Effect.succeed(images.copyOf(path)));

it("copies only existing images inside the checkout, under the path their link names", async () => {
  const shot = join(checkout, "shot.png");
  const outside = join(root, "outside.png");
  await writeFile(shot, "shot");
  await writeFile(outside, "outside");
  await symlink(outside, join(checkout, "linked.png"));
  await symlink(checkout, join(root, "alias"));
  const alias = join(root, "alias", "shot.png");
  await mkdir(join(checkout, "folder.png"));
  await save([
    shot,
    alias,
    outside,
    join(checkout, "linked.png"),
    join(checkout, "folder.png"),
    join(checkout, "missing.png"),
    join(checkout, "shot.png", "not-a-folder.png"),
  ]);
  expect(await readdir(saved)).toHaveLength(3);
  expect(await readFile(await copyOf(shot), "utf8")).toBe("shot");
  expect(await readFile(await copyOf(alias), "utf8")).toBe("shot");
  expect(await readFile(await copyOf(join(checkout, "linked.png")), "utf8")).toBe("outside");
});

it("does not create storage when nothing needs saving", async () => {
  await save([join(checkout, "missing.png")]);
  expect(await readdir(root)).toEqual(["checkout"]);
});

it("replaces an older copy of the same path and deletes the oldest copies over the limit", async () => {
  const paths = ["a", "b", "c"].map((name) => join(checkout, `${name}.png`));
  const [a, b, c] = paths as [string, string, string];
  for (const path of paths) await writeFile(path, "1234");
  await save([a], 10);
  await save([b], 10);
  await utimes(await copyOf(a), 1, 1);
  await utimes(await copyOf(b), 2, 2);
  // Saving it again makes it the newest one.
  await writeFile(a, "5678");
  await save([a], 10);
  await save([c], 10);
  expect((await readdir(saved)).map((name) => join(saved, name)).sort()).toEqual(
    [await copyOf(a), await copyOf(c)].sort(),
  );
  expect(await readFile(await copyOf(a), "utf8")).toBe("5678");
});

it("fails without deleting older copies when the images cannot fit or cannot be written", async () => {
  const [old, big] = [join(checkout, "old.png"), join(checkout, "big.png")] as const;
  await writeFile(old, "1234");
  await writeFile(big, "12345678901");
  await save([old], 10);
  await expect(save([big], 10)).rejects.toThrow(/Cake keeps at most/);
  expect(await readFile(await copyOf(old), "utf8")).toBe("1234");

  saved = join(checkout, "old.png");
  await expect(save([big])).rejects.toThrow(/EEXIST|ENOTDIR/);
});
