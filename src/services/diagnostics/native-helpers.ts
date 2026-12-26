import type { OwnProcess } from "../../contracts/application/process-use";

interface Helper extends OwnProcess {
  usedAt: number;
}

const helpers = new Set<Helper>();

/**
 * Counts a bundled program as part of Cake. Only call this for Cake's own programs: anything
 * else that Cake starts stays out of its resource use because nothing names it.
 */
export function trackNativeHelper(
  child: { readonly pid?: number | undefined; once(event: "exit", listener: () => void): void },
  part: string,
) {
  const { pid } = child;
  if (pid === undefined) return { used: () => {} };
  const helper: Helper = { pid, part, usedAt: Date.now() };
  helpers.add(helper);
  child.once("exit", () => helpers.delete(helper));
  return {
    /** Work was requested, so its CPU use is wanted. */
    used: () => {
      helper.usedAt = Date.now();
    },
  };
}

export const nativeHelpers = (): readonly OwnProcess[] =>
  [...helpers].map(({ pid, part }) => ({ pid, part }));

export const nativeHelpersUsedSince = (time: number) =>
  [...helpers].some(({ usedAt }) => usedAt >= time);
