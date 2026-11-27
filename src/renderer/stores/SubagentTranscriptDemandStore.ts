import { observable, Store } from "r-state-tree";
import type { SubagentWorkerTarget } from "../../contracts/subagents/subagent-data";

export const subagentTranscriptKey = ({ parentSessionId, handleId }: SubagentWorkerTarget) =>
  JSON.stringify([parentSessionId, handleId]);

/** Only mounted worker panes and exact worker-message reveals retain a transcript. */
export class SubagentTranscriptDemandStore extends Store {
  private readonly readers = observable(new Map<string, number>());
  private readonly demanded = observable(new Map<string, SubagentWorkerTarget>());

  get targets(): readonly SubagentWorkerTarget[] {
    return [...this.demanded.values()];
  }

  retain({ parentSessionId, handleId }: SubagentWorkerTarget) {
    const target = { parentSessionId, handleId };
    const key = subagentTranscriptKey(target);
    const count = this.readers.get(key) ?? 0;
    this.readers.set(key, count + 1);
    if (count === 0) this.demanded.set(key, target);
    let released = false;
    return () => {
      if (released || this.signal.aborted) return;
      released = true;
      const remaining = (this.readers.get(key) ?? 1) - 1;
      if (remaining > 0) this.readers.set(key, remaining);
      else {
        this.readers.delete(key);
        this.demanded.delete(key);
      }
    };
  }
}
