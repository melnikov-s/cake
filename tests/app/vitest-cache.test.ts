import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { vitestCache } from "../../scripts/vitest-cache";

const start = Date.now();
const hour = 60 * 60_000;
let checkout: string;
beforeEach(() => {
  checkout = mkdtempSync(join(tmpdir(), "cake-vitest-cache-"));
});
afterEach(() => rmSync(checkout, { recursive: true, force: true }));

const folder = (number: number) => join(checkout, ".vitest-cache", String(number));
const use = (number: number) => ({ fsModuleCache: true, fsModuleCachePath: folder(number) });

/** Creating 10,000 files takes seconds, so only the first test uses the real limit. */
const limit = 100;
const cache = (now = Date.now()) => vitestCache(checkout, now, limit);

function fill(number: number, files = limit) {
  mkdirSync(folder(number), { recursive: true });
  for (let file = 0; file < files; file++) writeFileSync(join(folder(number), `${file}`), "");
}

describe("the Vitest module cache", () => {
  it("is reused by later runs until it is full", () => {
    expect(vitestCache(checkout)).toEqual(use(1));
    fill(1, 9_999);
    expect(vitestCache(checkout, start + 100 * hour)).toEqual(use(1));
    fill(1, 10_000);
    expect(vitestCache(checkout)).toEqual(use(2));
  });

  it("starts a new folder when full and keeps the old one for runs that still read it", () => {
    fill(1);
    expect(cache()).toEqual(use(2));
    expect(cache(start + 2 * hour)).toEqual(use(2));
    expect(readdirSync(folder(1))).toHaveLength(limit);
    expect(cache(start + 4 * hour)).toEqual(use(2));
    expect(existsSync(folder(1))).toBe(false);
  });

  it("never has more than two folders, however fast they fill", () => {
    fill(1);
    cache();
    fill(2);
    expect(cache()).toEqual({ fsModuleCache: false });
    expect(cache(start + 4 * hour)).toEqual(use(3));
    expect(readdirSync(join(checkout, ".vitest-cache")).sort()).toEqual(["2", "3"]);
  });

  it("lets several runs start while an old folder is being deleted", async () => {
    fill(1);
    cache();
    const script = `
      import { vitestCache } from ${JSON.stringify(resolve(import.meta.dirname, "../../scripts/vitest-cache.ts"))};
      console.log(JSON.stringify(vitestCache(${JSON.stringify(checkout)}, Date.now() + ${4 * hour}, ${limit})));`;
    const runs = await Promise.all(
      Array.from({ length: 4 }, () =>
        promisify(execFile)(process.execPath, ["--input-type=module", "-e", script]),
      ),
    );
    expect(runs.map(({ stdout }) => JSON.parse(stdout))).toEqual(Array(4).fill(use(2)));
    expect(readdirSync(join(checkout, ".vitest-cache"))).toEqual(["2"]);
  });
});
