#!/usr/bin/env node
// Stands in for the native speech helper, which needs its model. It speaks the same protocol and
// answers with what it can prove without one: every sound is speech, and its words say how many
// packets of 20 ms it is long. If it is asked for word times, there is one word for each whole second.
import { createInterface } from "node:readline";

const answer = (reply) => process.stdout.write(`${JSON.stringify(reply)}\n`);
const PACKET_BYTES = 320 * 4;
const samplesOf = (packets) => {
  const samples = Buffer.alloc(packets * PACKET_BYTES);
  for (let offset = 0; offset < samples.length; offset += 4) samples.writeFloatLE(0.1, offset);
  return samples.toString("base64");
};
let utterance;
let bytes = 0;
// test-time: process — Simulate the native helper loading a model before reporting ready.
setTimeout(() => answer({ ready: true }), Number(process.env.CAKE_TEST_MODEL_LOAD_MS ?? 0));
createInterface({ input: process.stdin }).on("line", (line) => {
  const { operation, utteranceId, opus = "", pcm = "", wordTimes } = JSON.parse(line);
  if (operation === "detectSpeech") return answer({ speech: true });
  if (operation === "decode") {
    const framed = Buffer.from(opus, "base64");
    let packets = 0;
    for (let offset = 0; offset < framed.length; packets++) {
      const size = framed.readUInt16BE(offset);
      const toc = framed[offset + 2];
      const [config, stereo, code] = [toc >> 3, toc & 4, toc & 3];
      // RFC 6716, table 2: these configurations carry frames of 20 ms.
      if (stereo || code || ![1, 5, 9, 13, 15, 19, 23, 27, 31].includes(config))
        return answer({ error: `Unexpected Opus packet ${toc}` });
      offset += 2 + size;
    }
    return answer({ pcm: samplesOf(packets) });
  }
  if (utteranceId !== utterance) {
    utterance = utteranceId;
    bytes = 0;
  }
  bytes += Buffer.from(pcm, "base64").length;
  const packets = Math.round(bytes / PACKET_BYTES);
  const seconds = Array.from({ length: Math.floor(packets / 50) }, (_, second) => second);
  answer({
    text: `Question heard${packets}`,
    ...(wordTimes && {
      words: seconds.map((second) => ({
        text: `s${second}`,
        startMs: second * 1_000,
        endMs: second * 1_000 + 900,
      })),
    }),
  });
});
