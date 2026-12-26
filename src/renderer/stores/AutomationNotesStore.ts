import { Store } from "r-state-tree";
import type { AutomationId } from "../../contracts/automations/automation-data";
import type { AutomationNotePage } from "../../contracts/automations/automation-notes";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";

export class AutomationNotesStore extends Store {
  automationId: AutomationId | undefined;
  notes: readonly AutomationNotePage[] = [];
  nextBefore: number | null = null;
  selected: AutomationNotePage | undefined;
  loading = false;
  error: string | undefined;
  /** The current or failed read continues the shown list or note. */
  readingMore = false;
  private request: AbortController | undefined;

  constructor(props: AutomationNotesStore["props"]) {
    super(props);
    this.effect(() => () => this.request?.abort());
  }

  select(id: AutomationId | undefined) {
    this.request?.abort();
    this.automationId = id;
    this.notes = [];
    this.selected = undefined;
    this.nextBefore = null;
    this.loading = false;
    this.error = undefined;
  }

  private async run(
    more: boolean,
    operation: (automationId: AutomationId, signal: AbortSignal) => Promise<void>,
  ) {
    if (!this.automationId || this.loading) return;
    const request = new AbortController();
    this.request = request;
    const signal = AbortSignal.any([request.signal, this.signal]);
    this.loading = true;
    this.error = undefined;
    this.readingMore = more;
    try {
      await operation(this.automationId, signal);
    } catch (error) {
      if (!signal.aborted) this.error = describeError(error).message;
    } finally {
      if (this.request === request) {
        this.request = undefined;
        this.loading = false;
      }
    }
  }

  load(more = false) {
    const before = more ? (this.nextBefore ?? undefined) : undefined;
    return this.run(more, async (automationId, signal) => {
      const result = await ClientContext.consume(this)!.automations.notes(
        { automationId, ...(before ? { before } : null) },
        { signal },
      );
      if (signal.aborted) return;
      this.notes = more ? [...this.notes, ...result.notes] : result.notes;
      this.nextBefore = result.nextBefore;
    });
  }

  read(sourceId: string, more = false) {
    const previous = more && this.selected?.sourceId === sourceId ? this.selected : undefined;
    return this.run(more, async (automationId, signal) => {
      const result = await ClientContext.consume(this)!.automations.readNote(
        {
          automationId,
          sourceId,
          ...(previous?.nextOffset ? { offset: previous.nextOffset } : null),
        },
        { signal },
      );
      if (!signal.aborted)
        this.selected = previous ? { ...result, text: previous.text + result.text } : result;
    });
  }

  back() {
    this.request?.abort();
    this.request = undefined;
    this.loading = false;
    this.selected = undefined;
    this.error = undefined;
  }
}
