import type { OwnProcess } from "../../contracts/application/process-use";

interface Helper extends OwnProcess {
  /** Whether it is part of Cake itself, and so of its memory and CPU. */
  readonly own: boolean;
  usedAt: number;
  stopping: boolean;
}
type Child = { readonly pid?: number | undefined; once(event: "exit", listener: () => void): void };

const helpers = new Set<Helper>();

function track(child: Child, part: string, own: boolean) {
  const { pid } = child;
  if (pid === undefined) return { used: () => {}, stopping: () => {} };
  const helper: Helper = { pid, part, own, usedAt: Date.now(), stopping: false };
  helpers.add(helper);
  child.once("exit", () => helpers.delete(helper));
  return {
    /** Work was requested, so its CPU use is wanted. */
    used: () => {
      helper.usedAt = Date.now();
    },
    /** Cake told it to stop. One that keeps running from here on is abandoned. */
    stopping: () => {
      helper.stopping = true;
    },
  };
}

/**
 * Counts a bundled program as part of Cake. Only call this for Cake's own programs: anything
 * else that Cake starts stays out of its resource use because nothing names it.
 */
export const trackNativeHelper = (child: Child, part: string) => track(child, part, true);

/**
 * Names a program that Cake runs for itself but did not make, such as an editor server. Its memory
 * and CPU are not Cake's, but Cake must not leave it running. Never for what a user or an agent
 * started: that may outlive Cake on purpose.
 */
export const trackHostedHelper = (child: Child, part: string) => track(child, part, false);

export const nativeHelpers = (): readonly OwnProcess[] =>
  [...helpers].filter(({ own }) => own).map(({ pid, part }) => ({ pid, part }));

export const nativeHelpersUsedSince = (time: number) =>
  [...helpers].some(({ own, usedAt }) => own && usedAt >= time);

/** Every tracked program of this Cake that has not ended. */
export const trackedHelpers = (): readonly (OwnProcess & { readonly stopping: boolean })[] =>
  [...helpers].map(({ pid, part, stopping }) => ({ pid, part, stopping }));
