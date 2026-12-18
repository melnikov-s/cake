import type { ProviderCheckpoint, ProviderFrame } from "../../contracts/cloud-agent";

/** Pure protocol decision for the current authorized subscription only. This
 * does not advance a cursor: the consumer must commit the entire change and
 * checkpoint together before passing the next durable position. */
export function planProviderFrame(current: ProviderCheckpoint, frame: ProviderFrame) {
  switch (frame.kind) {
    case "access-denied":
      return { kind: "purge" } as const;
    case "access-changed":
      return { kind: "reauthorize" } as const;
    case "cursor-expired":
      return { kind: "resnapshot" } as const;
    case "caught-up":
    case "change": {
      const next = frame.checkpoint;
      const a = current.scope;
      const b = next.scope;
      if (
        a.providerId !== b.providerId ||
        a.accountId !== b.accountId ||
        a.providerProjectId !== b.providerProjectId ||
        a.sessionId !== b.sessionId ||
        a.accessRevision !== b.accessRevision
      )
        return { kind: "reauthorize" } as const;
      const same = current.sequence === next.sequence && current.cursor === next.cursor;
      if (frame.kind === "caught-up")
        return same ? ({ kind: "live" } as const) : ({ kind: "resnapshot" } as const);
      // Within a visibility revision each position names one immutable event.
      if (same || next.sequence < current.sequence) return { kind: "duplicate" } as const;
      if (
        next.sequence !== current.sequence + 1 ||
        frame.previousCursor !== current.cursor ||
        next.cursor === current.cursor
      )
        return { kind: "resnapshot" } as const;
      return { kind: "commit", change: frame } as const;
    }
  }
}
