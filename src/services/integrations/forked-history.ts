import { Effect, Stream } from "effect";
import type { ConversationSnapshot } from "../../contracts/conversations/session-contract";
import type { CakeSessionHandle } from "./CakeSessionRuntimes";

type Parts = ConversationSnapshot["parts"];

/**
 * Marks the rows that a fork has of its parent, as `through` names the last of them. The copied
 * transcript holds them like any other, but they are not what this session did.
 */
export function markInheritedHistory(handle: CakeSessionHandle, through: string) {
  // Pages before the one with the last inherited row have nothing but inherited rows.
  let passed = false;
  const mark = <P extends Parts[number]>(parts: readonly P[]): P[] => {
    const last = parts.findLastIndex(({ id }) => id === through);
    const end = last < 0 && passed ? parts.length : last + 1;
    passed ||= last >= 0;
    return parts.map((part, index) => (index < end ? { ...part, originalHistory: true } : part));
  };
  const snapshot = (value: ConversationSnapshot): ConversationSnapshot => {
    // The latest page: whatever is older was not on it.
    passed = false;
    return { ...value, parts: mark(value.parts) };
  };
  const { history } = handle;
  return {
    ...handle,
    snapshot: () => handle.snapshot().pipe(Effect.map(snapshot)),
    updates: handle.updates.pipe(
      Stream.map((update) =>
        update._tag === "Snapshot"
          ? { ...update, snapshot: snapshot(update.snapshot) }
          : update.event.type === "snapshot-updated"
            ? {
                ...update,
                event: { ...update.event, snapshot: snapshot(update.event.snapshot) },
              }
            : update,
      ),
    ),
    ...(history
      ? {
          history: (cursor: string) =>
            history(cursor).pipe(Effect.map((page) => ({ ...page, parts: mark(page.parts) }))),
        }
      : null),
  } satisfies CakeSessionHandle;
}
