import { Store, child, createStore, observable } from "r-state-tree";
import { sharedRunOf } from "../../contracts/conversations/shared-run";
import type {
  AutomationOccurrence,
  AutomationOccurrenceId,
  AutomationRun,
  AutomationRunId,
} from "../../contracts/automations/automation-data";
import type { AutomationHistoryInput } from "../../contracts/automations/automation-control";
import { ClientContext } from "./context/ClientContext";
import { SharedRunPromptStore } from "./SharedRunPromptStore";

/** Whose runs to read: one automation's, or those of a project or of everything. */
type AutomationHistoryTarget = Pick<AutomationHistoryInput, "automationId" | "context">;

/** Occurrence provenance and real run links, independently paged from definition and memory. */
export class AutomationHistoryStore extends Store {
  private target: AutomationHistoryTarget = {};
  readonly occurrences: AutomationOccurrence[] = observable([]);
  readonly runs: AutomationRun[] = observable([]);
  total = 0;
  nextOffset: number | null = null;
  loaded = false;
  loading = false;
  changing = false;
  error: string | undefined;
  /** The current or failed read is for the next page. */
  readingMore = false;
  private request: AbortController | undefined;
  private get client() {
    return ClientContext.consume(this)!;
  }

  constructor(props: AutomationHistoryStore["props"]) {
    super(props);
    this.effect(() => () => this.request?.abort());
  }

  /** Reads what is new since the last time, and keeps the older pages that were read. */
  async show(target: AutomationHistoryTarget) {
    const same = JSON.stringify(target) === JSON.stringify(this.target);
    if (!same) this.select(target);
    await this.load();
  }

  private select(target: AutomationHistoryTarget) {
    this.request?.abort();
    this.target = target;
    this.occurrences.splice(0);
    this.runs.splice(0);
    this.total = 0;
    this.nextOffset = null;
    this.loaded = false;
    this.loading = false;
    this.error = undefined;
    this.readingMore = false;
  }

  async load(more = false) {
    const { target } = this;
    if (more && (this.loading || this.nextOffset === null)) return;
    this.request?.abort();
    const request = new AbortController();
    this.request = request;
    this.loading = true;
    this.error = undefined;
    this.readingMore = more;
    try {
      const page = await this.client.automations.history(
        {
          ...target,
          offset: more ? (this.nextOffset ?? 0) : 0,
          limit: 20,
        },
        { signal: AbortSignal.any([this.signal, request.signal]) },
      );
      if (this.signal.aborted || request.signal.aborted) return;
      const known = new Set(this.occurrences.map(({ id }) => id));
      const added = page.occurrences.filter(({ id }) => !known.has(id));
      // Without a row in common, what was read before may not follow on from the newest page.
      const continues = more || added.length < page.occurrences.length;
      if (!continues) {
        this.occurrences.splice(0);
        this.runs.splice(0);
      }
      for (const occurrence of page.occurrences) {
        const index = this.occurrences.findIndex((item) => item.id === occurrence.id);
        if (index >= 0) this.occurrences[index] = occurrence;
      }
      this.occurrences.splice(more ? this.occurrences.length : 0, 0, ...added);
      for (const run of page.runs) {
        const index = this.runs.findIndex((item) => item.id === run.id);
        if (index >= 0) this.runs[index] = run;
        else this.runs.push(run);
      }
      this.total = page.total;
      // Reading the newest page again does not forget how far the older ones got.
      this.nextOffset =
        more || !continues || this.occurrences.length <= page.occurrences.length
          ? page.nextOffset
          : this.occurrences.length < page.total
            ? this.occurrences.length
            : null;
      this.loaded = true;
    } catch (error) {
      if (!this.signal.aborted && !request.signal.aborted)
        this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (!this.signal.aborted && !request.signal.aborted) this.loading = false;
    }
  }

  @child
  get sharedRunPrompt(): SharedRunPromptStore {
    return createStore(SharedRunPromptStore, {});
  }

  cancelRun(runId: AutomationRunId) {
    return this.sharedRunPrompt.attempt("stop", async (confirmSharedRun) => {
      await this.change(() =>
        this.client.automations.cancelRun(
          { runId, ...(confirmSharedRun === undefined ? null : { confirmSharedRun }) },
          { signal: this.signal },
        ),
      );
    });
  }
  async cancelQueued(occurrenceId: AutomationOccurrenceId) {
    return this.change(() =>
      this.client.automations.cancelQueued({ occurrenceId }, { signal: this.signal }),
    );
  }
  private async change(command: () => Promise<void>) {
    if (this.changing) return false;
    this.changing = true;
    this.error = undefined;
    this.readingMore = false;
    try {
      await command();
      if (this.signal.aborted) return false;
      await this.load();
      return true;
    } catch (error) {
      if (error instanceof Error && sharedRunOf(error)) throw error;
      if (!this.signal.aborted) this.error = error instanceof Error ? error.message : String(error);
      return false;
    } finally {
      if (!this.signal.aborted) this.changing = false;
    }
  }
}
