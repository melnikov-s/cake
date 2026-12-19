import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { voiceProfiles } from "../../../src/services/dictation/voice-profiles";

const profile = { id: "me", name: "Private name", embedding: Array(256).fill(0.0625) };
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cake-voices-"));
});
afterEach(async () => {
  await rm(root, { force: true, recursive: true });
});
const encryption = () => ({
  available: vi.fn(async () => true),
  encrypt: vi.fn(async (_value: string) => Buffer.from("opaque")),
  decrypt: vi.fn(async (_value: Uint8Array) => JSON.stringify({ version: 1, voices: [profile] })),
});

it("persists only private ciphertext, reads across restarts and removes the final profile file", async () => {
  const adapter = encryption();
  const store = voiceProfiles(root, adapter);
  expect(await store.load()).toEqual([]);
  expect(adapter.available).not.toHaveBeenCalled();
  await store.save([profile]);
  const target = join(root, "voices.enc");
  expect(await readdir(root)).toEqual(["voices.enc"]);
  expect((await stat(target)).mode & 0o777).toBe(0o600);
  expect(await readFile(target, "utf8")).toBe("opaque");
  expect(adapter.encrypt).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify({ version: 1, voices: [profile] }),
  );
  const restarted = voiceProfiles(root, adapter);
  expect(await restarted.load()).toEqual([profile]);
  expect(adapter.decrypt).toHaveBeenCalledExactlyOnceWith(Buffer.from("opaque"));
  await restarted.save([]);
  expect(await readdir(root)).toEqual([]);
});

it("fails closed without leaking private errors or overwriting data if encryption or decryption fails", async () => {
  const adapter = encryption();
  const store = voiceProfiles(root, adapter);
  const target = join(root, "voices.enc");
  await writeFile(target, "existing");
  adapter.available.mockResolvedValue(false);
  await expect(store.load()).rejects.toMatchObject({ code: "configuration" });
  await expect(store.save([profile])).rejects.toMatchObject({ code: "configuration" });
  expect(adapter.encrypt).not.toHaveBeenCalled();
  expect(adapter.decrypt).not.toHaveBeenCalled();
  adapter.available.mockResolvedValue(true);
  adapter.encrypt.mockRejectedValue(new Error("Private name"));
  await expect(store.save([profile])).rejects.toMatchObject({
    message: expect.not.stringContaining("Private name"),
  });
  adapter.decrypt.mockResolvedValue(
    JSON.stringify({ version: 1, voices: [{ ...profile, embedding: [1] }] }),
  );
  await expect(store.load()).rejects.toMatchObject({
    message: expect.not.stringContaining("Private name"),
  });
  expect(await readFile(target, "utf8")).toBe("existing");
});
