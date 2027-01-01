import { createHash } from "node:crypto";
import { appendFile, chmod, mkdir, open, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import phononManifest from "../../src/services/speech/phonon-manifest.json" with { type: "json" };
import phononVoices from "../../src/services/speech/phonon-voices.json" with { type: "json" };
import pocketManifest from "../../src/services/speech/pocket-tts-manifest.json" with { type: "json" };

/** Replaces only the native speech engine and its model. Settings, installation checks, the helper
 * process, RPC and playback stay real. The engine records each phrase and speaks when told to. */
export async function seedLocalSpeech({
  helperDirectory,
  userData,
  installed = true,
}: {
  /** The directory of the dictation helper: Cake looks for the speech helper beside it. */
  helperDirectory: string;
  userData: string;
  installed?: boolean;
}) {
  const requests = join(helperDirectory, "speech-requests.jsonl");
  const replies = join(helperDirectory, "speech-replies.jsonl");
  const helper = join(helperDirectory, "cake-speech");
  await mkdir(helperDirectory, { recursive: true });
  await writeFile(requests, "");
  await writeFile(replies, "");
  await writeFile(
    helper,
    `#!${process.execPath}
const fs = require('node:fs');
const replies = () => fs.readFileSync(${JSON.stringify(replies)}, 'utf8').split('\\n').slice(0, -1);
// A restarted engine must not repeat what an interrupted one was told to say.
let sent = replies().length;
setInterval(() => {
  for (const reply of replies().slice(sent)) {
    process.stdout.write(reply + '\\n');
    sent++;
  }
}, 10);
process.stdout.write(JSON.stringify({ ready: true }) + '\\n');
require('node:readline').createInterface({ input: process.stdin })
  .on('line', (line) => fs.appendFileSync(${JSON.stringify(requests)}, line + '\\n'))
  .on('close', () => process.exit());
`,
  );
  await chmod(helper, 0o755);
  await writeFile(join(helperDirectory, "phonon-manifest.json"), JSON.stringify(phononManifest));
  await writeFile(join(helperDirectory, "phonon-voices.json"), JSON.stringify(phononVoices));
  await writeFile(
    join(helperDirectory, "pocket-tts-manifest.json"),
    JSON.stringify(pocketManifest),
  );
  if (installed) {
    const model = join(userData, "speech-output", "phonon", "model");
    for (const file of phononManifest.files) {
      const path = join(model, phononManifest.modelDirectory, file.path);
      await mkdir(dirname(path), { recursive: true });
      const handle = await open(path, "w");
      await handle.truncate(file.bytes);
      await handle.close();
    }
    await writeFile(
      join(model, "installation.sha256"),
      createHash("sha256").update(JSON.stringify(phononManifest)).digest("hex"),
    );
  }
  const reply = (...lines: readonly object[]) =>
    appendFile(replies, lines.map((line) => JSON.stringify(line) + "\n").join(""));
  const received = async (): Promise<{ text: string; voice: string; speed: number }[]> =>
    (await readFile(requests, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return {
    helper,
    received,
    phrases: async () => (await received()).map(({ text }) => text),
    /** Speaks 0.3 seconds of a tone, which is enough to begin with, and with `finish` ends the phrase. */
    speak(finish = false) {
      const pcm = Buffer.alloc(14_400);
      for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.sin(i / 20) * 8000, i * 2);
      return reply({ pcm: pcm.toString("base64") }, ...(finish ? [{ done: true }] : []));
    },
    /** Half a sample, which Cake must refuse to play. */
    speakInvalid: () => reply({ pcm: "AA==" }),
  };
}
