/** Fewer runs than this say little about what is usual. */
const ENOUGH_RUNS = 20;
/** Before that, and as the least that ever counts as slow. */
const SLOW_UNKNOWN_MS = 5_000;
const SLOW_LEAST_MS = 2_000;
const TIMES_USUAL = 5;
const MAX_NAMES = 1_000;
/** Doubling buckets from 1 ms to over an hour. */
const BUCKETS = 24;

/** What each operation usually takes in this run of Cake: 24 counters per name. */
export class OperationDurations {
  private readonly runs = new Map<string, Uint32Array>();

  add(name: string, ms: number) {
    let buckets = this.runs.get(name);
    if (!buckets) {
      if (this.runs.size >= MAX_NAMES) return;
      this.runs.set(name, (buckets = new Uint32Array(BUCKETS)));
    }
    const bucket = ms < 1 ? 0 : Math.min(BUCKETS - 1, Math.floor(Math.log2(ms)) + 1);
    buckets[bucket] = buckets[bucket]! + 1;
  }

  /** False for one that never ended yet, such as a worker that runs as long as Cake does. */
  known(name: string) {
    return this.runs.has(name);
  }

  /** The time 19 of 20 runs stayed below, to the next power of two. */
  usual(name: string): number | undefined {
    const buckets = this.runs.get(name);
    const total = buckets?.reduce((sum, count) => sum + count, 0) ?? 0;
    if (!buckets || total < ENOUGH_RUNS) return undefined;
    let below = 0;
    for (const [index, count] of buckets.entries()) {
      below += count;
      if (below >= total * 0.95) return 2 ** index;
    }
    return undefined;
  }

  slowAfter(name: string): number {
    const usual = this.usual(name);
    return usual === undefined ? SLOW_UNKNOWN_MS : Math.max(SLOW_LEAST_MS, usual * TIMES_USUAL);
  }
}
