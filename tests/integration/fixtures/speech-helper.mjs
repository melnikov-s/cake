#!/usr/bin/env node
// Stands in for the native speech helper, which needs its model. It speaks the same protocol and
// answers with what it can prove without one: how many Opus packets of 20 ms mono it received.
import { createInterface } from "node:readline";

const answer = (reply) => process.stdout.write(`${JSON.stringify(reply)}\n`);
let utterance;
let packets = 0;
setTimeout(() => answer({ ready: true }), Number(process.env.CAKE_TEST_MODEL_LOAD_MS ?? 0));
createInterface({ input: process.stdin }).on("line", (line) => {
  const { utteranceId, opus = "" } = JSON.parse(line);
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
  answer({ text: `Question heard${packets}` });
});
