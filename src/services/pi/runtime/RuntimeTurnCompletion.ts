import type { InternalInput } from "../../../contracts/conversations/internal-input";

/**
 * Rejection for accepted input the user withdrew: an abort, a removed queue
 * row, or a cleared queue. It is a cancellation, never a runtime failure.
 */
export class TurnCanceledError extends Error {
  override readonly name = "TurnCanceledError";
}

/**
 * Rejection when a runtime closed while durable storage still owns the accepted
 * input. The input has no outcome yet: whichever engine next opens the
 * conversation continues it, and restart recovery re-attaches to its result.
 */
export class TurnDetachedError extends Error {
  override readonly name = "TurnDetachedError";
}

/** Correlates accepted Pi input with consumption and the actual settled run. */
export class RuntimeTurnCompletion {
  private readonly pending = new Map<
    string,
    {
      content: string;
      consumed: boolean;
      mayTransform: boolean;
      internal?: InternalInput;
      resolve(): void;
      reject(error: Error): void;
    }
  >();

  track(id: string, content: string, mayTransform = false, internal?: InternalInput) {
    const completion = new Promise<void>((resolve, reject) => {
      this.pending.set(id, { content, consumed: false, mayTransform, internal, resolve, reject });
    });
    // Delivery can still be awaiting Pi when an abort rejects its completion.
    void completion.catch(() => undefined);
    return completion;
  }

  updateQueued(id: string, content: string, internal?: InternalInput) {
    const item = this.pending.get(id);
    if (!item || item.consumed) return;
    item.content = content;
    item.internal = internal;
  }

  internalInput(content: string) {
    return [...this.pending.values()].find((item) => !item.consumed && item.content === content)
      ?.internal;
  }

  internalInputById(id: string) {
    return this.pending.get(id)?.internal;
  }

  /** The input that this content belongs to, which `consume` would take. */
  waitingId(content: string, turnId?: string) {
    const waiting = [...this.pending].filter(([, item]) => !item.consumed);
    const entry = turnId
      ? waiting.find(([id]) => id === turnId)
      : (waiting.find(([, item]) => item.content === content) ??
        waiting.find(([, item]) => item.mayTransform));
    return entry?.[0];
  }

  consume(content: string, turnId?: string) {
    const id = this.waitingId(content, turnId);
    const item = id === undefined ? undefined : this.pending.get(id);
    if (item) item.consumed = true;
    return id;
  }

  executingIds() {
    return [...this.pending].filter(([, item]) => item.consumed).map(([id]) => id);
  }

  settle() {
    for (const [id, item] of this.pending) {
      if (!item.consumed) continue;
      this.pending.delete(id);
      item.resolve();
    }
  }

  forget(id: string) {
    this.pending.delete(id);
  }

  finishHandledInput(id: string) {
    this.pending.get(id)?.resolve();
    this.pending.delete(id);
  }

  failHandledInput(id: string, error: unknown) {
    this.pending.get(id)?.reject(error instanceof Error ? error : new Error(String(error)));
    this.pending.delete(id);
  }

  /** Rejects one unconsumed correlation whose input was removed from the queue. */
  cancelQueued(content: string) {
    const match = [...this.pending].find(([, item]) => !item.consumed && item.content === content);
    if (!match) return;
    this.pending.delete(match[0]);
    match[1].reject(new TurnCanceledError("Queued input was canceled"));
  }

  cancel(queuedOnly = false) {
    for (const [id, item] of this.pending) {
      if (queuedOnly && item.consumed) continue;
      this.pending.delete(id);
      item.reject(
        new TurnCanceledError(queuedOnly ? "Queued input was canceled" : "Session was aborted"),
      );
    }
  }

  /** Rejects only input already consumed by the active run, preserving held queue work. */
  cancelExecuting() {
    const ids = this.executingIds();
    for (const id of ids) {
      const item = this.pending.get(id);
      if (!item) continue;
      this.pending.delete(id);
      item.reject(new TurnCanceledError("Session was aborted"));
    }
    return ids;
  }
}
