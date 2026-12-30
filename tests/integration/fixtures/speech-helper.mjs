#!/usr/bin/env node
// Stands in for the native speech helper, which needs its model. It speaks the same protocol and
// answers with what it can prove without one: how many Opus packets of 20 ms mono it received, and
// if it is asked for word times, one word for each whole second of them.
import { createInterface } from "node:readline";

const answer = (reply) => process.stdout.write(`${JSON.stringify(reply)}\n`);
let utterance;
let packets = 0;
// test-time: process — Simulate the native helper loading a model before reporting ready.
setTimeout(() => answer({ ready: true }), Number(process.env.CAKE_TEST_MODEL_LOAD_MS ?? 0));
createInterface({ input: process.stdin }).on("line", (line) => {
  const { utteranceId, opus = "", wordTimes } = JSON.parse(line);
  if (utteranceId !== utterance) {
    utterance = utteranceId;
    packets = 0;
  }
  const framed = Buffer.from(opus, "base64");
  for (let offset = 0; offset < framed.length; packets++) {
    const size = framed.readUInt16BE(offset);
    const toc = framed[offset + 2];
    const [config, stereo, code] = [toc >> 3, toc & 4, toc & 3];
    // RFC 6716, table 2: these configurations carry frames of 20 ms.
    if (stereo || code || ![1, 5, 9, 13, 15, 19, 23, 27, 31].includes(config))
      return answer({ error: `Unexpected Opus packet ${toc}` });
    offset += 2 + size;
  }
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
