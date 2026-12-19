import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import {
  DictationError,
  DictationVoice,
  type DictationVoiceList,
} from "../../contracts/dictation/dictation-data";
import type { SpeechKeyEncryption } from "../speech/SpeechOutputStorageLive";

export const VoiceEmbedding = Schema.Array(Schema.Finite).check(
  Schema.isMinLength(256),
  Schema.isMaxLength(256),
  Schema.makeFilter((values) => values.some((value) => value !== 0)),
);
const Profile = Schema.Struct({ ...DictationVoice.fields, embedding: VoiceEmbedding });
export interface VoiceProfile extends Schema.Schema.Type<typeof Profile> {}
const Profiles = Schema.Struct({
  version: Schema.Literal(1),
  voices: Schema.Array(Profile).check(
    Schema.makeFilter((voices) => new Set(voices.map((voice) => voice.id)).size === voices.length),
  ),
});

export const publicVoices = (profiles: readonly VoiceProfile[]): DictationVoiceList => ({
  voices: profiles.map(({ id, name }) => ({ id, name })),
});

/** Serialized by DictationLive with inference. No plaintext file, fallback key or raw audio. */
export function voiceProfiles(root: string, encryption: SpeechKeyEncryption) {
  const path = join(root, "voices.enc");
  const unavailable = () =>
    new DictationError({
      code: "configuration",
      message:
        "Could not access encrypted voice profiles. Check private storage and Keychain access.",
    });
  return {
    async load(): Promise<readonly VoiceProfile[]> {
      try {
        const encrypted = await readFile(path).catch((error: unknown) => {
          if (error instanceof Error && "code" in error && error.code === "ENOENT")
            return undefined;
          throw error;
        });
        if (!encrypted) return [];
        if (!(await encryption.available())) throw unavailable();
        const plaintext = await encryption.decrypt(encrypted);
        return (await Schema.decodeUnknownPromise(Profiles)(JSON.parse(plaintext))).voices;
      } catch {
        throw unavailable();
      }
    },
    async save(voices: readonly VoiceProfile[]) {
      try {
        if (!voices.length) return await rm(path, { force: true });
        const document = await Schema.decodeUnknownPromise(Profiles)({ version: 1, voices });
        if (!(await encryption.available())) throw unavailable();
        const ciphertext = await encryption.encrypt(JSON.stringify(document));
        await mkdir(root, { recursive: true, mode: 0o700 });
        const temporary = `${path}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, ciphertext, { flag: "wx", mode: 0o600 });
          await rename(temporary, path);
        } catch (error) {
          await rm(temporary, { force: true });
          throw error;
        }
      } catch {
        throw unavailable();
      }
    },
  };
}
