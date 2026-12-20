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

it("persists only private ciphertext, reads across restarts and keeps the policy after the final deletion", async () => {
  const adapter = encryption();
  const store = voiceProfiles(root, adapter);
  expect(await store.load()).toEqual({ voices: [] });
  expect(adapter.available).not.toHaveBeenCalled();
  await store.save([profile], ["me"]);
  const target = join(root, "voices.enc");
  expect(await readdir(root)).toEqual(["voices.enc"]);
  expect((await stat(target)).mode & 0o777).toBe(0o600);
  expect(await readFile(target, "utf8")).toBe("opaque");
  expect(adapter.encrypt).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify({ version: 2, voices: [profile], selection: ["me"] }),
  );
  const restarted = voiceProfiles(root, adapter);
  expect(await restarted.load()).toEqual({ voices: [profile] }); // legacy ciphertext
  expect(adapter.decrypt).toHaveBeenCalledExactlyOnceWith(Buffer.from("opaque"));
  await restarted.save([], []);
  expect(adapter.encrypt).toHaveBeenLastCalledWith(
    JSON.stringify({ version: 2, voices: [], selection: [] }),
  );
  expect(await readdir(root)).toEqual(["voices.enc"]);
});

it("restores acknowledged samples and policy from disk with a fresh adapter, including an empty blocked library", async () => {
  const fake = () => ({
    available: async () => true,
    encrypt: async (text: string) => Buffer.from(Buffer.from(text).toString("base64")),
    decrypt: async (bytes: Uint8Array) =>
      Buffer.from(Buffer.from(bytes).toString(), "base64").toString(),
  });
  const voices = [
    profile,
    { ...profile, id: "58253b00-6df6-4036-9675-d69a26591fa4", personal: true, name: "Quiet" },
  ];
  const legacy = await fake().encrypt(JSON.stringify({ version: 1, voices }));
  await writeFile(join(root, "voices.enc"), legacy);
  expect(await voiceProfiles(root, fake()).load()).toEqual({
    voices: [profile, { ...profile, id: voices[1]!.id, name: "Quiet" }],
  });
  expect(await readFile(join(root, "voices.enc"))).toEqual(legacy);
  await voiceProfiles(root, fake()).save(voices, ["me"]);
  expect(await voiceProfiles(root, fake()).load()).toEqual({ voices, selection: ["me"] });
  await voiceProfiles(root, fake()).save(voices, null);
  expect(await voiceProfiles(root, fake()).load()).toEqual({ voices, selection: null });
  await voiceProfiles(root, fake()).save([], []);
  expect(await voiceProfiles(root, fake()).load()).toEqual({ voices: [], selection: [] });
  await writeFile(
    join(root, "voices.enc"),
    await fake().encrypt(JSON.stringify({ version: 2, voices })),
  );
  await expect(voiceProfiles(root, fake()).load()).rejects.toMatchObject({ code: "configuration" });
});

it("fails closed without leaking private errors or overwriting data if encryption or decryption fails", async () => {
  const adapter = encryption();
  const store = voiceProfiles(root, adapter);
  const target = join(root, "voices.enc");
  await writeFile(target, "existing");
  adapter.available.mockResolvedValue(false);
  await expect(store.load()).rejects.toMatchObject({ code: "configuration" });
  await expect(store.save([profile], ["me"])).rejects.toMatchObject({ code: "configuration" });
  expect(adapter.encrypt).not.toHaveBeenCalled();
  expect(adapter.decrypt).not.toHaveBeenCalled();
  adapter.available.mockResolvedValue(true);
  adapter.encrypt.mockRejectedValue(new Error("Private name"));
  await expect(store.save([profile], ["me"])).rejects.toMatchObject({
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
