/** Only letters and digits decide whether two words are the same. */
const core = (word: string) =>
  word
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Index pairs of the words that a rewrite kept, in order (longest common subsequence).
 * A rewrite can drop, add and replace words, but the kept ones say where the others belong.
 */
export function keptWords(
  before: readonly string[],
  after: readonly string[],
): ReadonlyArray<readonly [before: number, after: number]> {
  const left = before.map(core);
  const right = after.map(core);
  const width = right.length + 1;
  const lengths = new Uint32Array((left.length + 1) * width);
  for (let i = left.length - 1; i >= 0; i--)
    for (let j = right.length - 1; j >= 0; j--)
      lengths[i * width + j] =
        left[i] && left[i] === right[j]
          ? 1 + lengths[(i + 1) * width + j + 1]!
          : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!);
  const pairs: Array<readonly [number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] && left[i] === right[j]) pairs.push([i++, j++]);
    else if (lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!) i++;
    else j++;
  }
  return pairs;
}
