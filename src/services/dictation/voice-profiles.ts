import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import {
  DictationError,
  DictationVoice,
  VoiceSelection,
  type DictationVoiceList,
} from "../../contracts/dictation/dictation-data";

/** Outside-world encryption adapter supplied by desktop main using Electron safeStorage.
 * available() is false for unavailable encryption or an insecure basic_text backend.
 */
export interface VoiceProfileEncryption {
  available(): Promise<boolean>;
  encrypt(plaintext: string): Promise<Uint8Array>;
  decrypt(ciphertext: Uint8Array): Promise<string>;
}

export const VoiceEmbedding = Schema.Array(Schema.Finite).check(
  Schema.isMinLength(256),
  Schema.isMaxLength(256),
  Schema.makeFilter((values) => values.some((value) => value !== 0)),
);
const Profile = Schema.Struct({ ...DictationVoice.fields, embedding: VoiceEmbedding });
export interface VoiceProfile extends Schema.Schema.Type<typeof Profile> {}
const voicesSchema = Schema.Array(Profile).check(
  Schema.makeFilter((voices) => new Set(voices.map((voice) => voice.id)).size === voices.length),
);
const Profiles = Schema.Struct({
  version: Schema.Literal(2),
  voices: voicesSchema,
  selection: VoiceSelection,
});
const StoredProfiles = Schema.Union([
  Profiles,
  Schema.Struct({ version: Schema.Literal(1), voices: voicesSchema }),
]);
export interface VoiceLibrary {
  voices: readonly VoiceProfile[];
  selection?: readonly string[] | null;
}

export const publicVoices = ({ voices, selection }: VoiceLibrary): DictationVoiceList => ({
  voices: voices.map(({ id, name, personal }) => ({
    id,
    name,
    ...(personal !== undefined && { personal }),
  })),
  ...(selection !== undefined && { selection }),
});

/** Serialized by DictationLive with inference. No plaintext file, fallback key or raw audio. */
export function voiceProfiles(root: string, encryption: VoiceProfileEncryption) {
  const path = join(root, "voices.enc");
  const unavailable = () =>
    new DictationError({
      code: "configuration",
      message:
        "Could not access encrypted voice profiles. Check private storage and Keychain access.",
    });
  return {
    async load(): Promise<VoiceLibrary> {
      try {
        const encrypted = await readFile(path).catch((error: unknown) => {
          if (error instanceof Error && "code" in error && error.code === "ENOENT")
            return undefined;
          throw error;
        });
        if (!encrypted) return { voices: [] };
        if (!(await encryption.available())) throw unavailable();
        const plaintext = await encryption.decrypt(encrypted);
        const document = await Schema.decodeUnknownPromise(StoredProfiles)(JSON.parse(plaintext));
        return document.version === 1
          ? { voices: document.voices.map(({ id, name, embedding }) => ({ id, name, embedding })) }
          : { voices: document.voices, selection: document.selection };
      } catch {
        throw unavailable();
      }
    },
    async save(voices: readonly VoiceProfile[], selection: readonly string[] | null) {
      try {
        // Even an empty library can hold a restrictive policy.
        const document = await Schema.decodeUnknownPromise(Profiles)({
          version: 2,
          voices,
          selection,
        });
        if (!(await encryption.available())) throw unavailable();
        const ciphertext = await encryption.encrypt(JSON.stringify(document));
        await mkdir(root, { recursive: true, mode: 0o700 });
        const temporary = `${path}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, ciphertext, { flag: "wx", mode: 0o600, flush: true });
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
