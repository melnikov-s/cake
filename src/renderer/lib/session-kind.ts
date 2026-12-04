/** Presentation lane for active Project Sessions; never an ownership or authority boundary. */
export type SessionKind = "user" | "delegated";

export const sessionKinds: readonly SessionKind[] = ["user", "delegated"];

export const sessionKind = (
  session: { purpose?: "user" | "delegated" } | undefined,
): SessionKind => (session?.purpose === "delegated" ? "delegated" : "user");

/** Classify a single project's active families the same way in the list and in cold tab counts. */
export function activeFamilySessionKinds(
  sessions: readonly {
    sessionId: string;
    familyParentSessionId?: string;
    purpose?: "user" | "delegated";
  }[],
): ReadonlyMap<string, SessionKind> {
  const parents = new Map(
    sessions.map((session) => [session.sessionId, session.familyParentSessionId]),
  );
  const roots = sessions.map(({ sessionId }) => {
    let root = sessionId;
    const seen = new Set([root]);
    for (
      let parent = parents.get(root);
      parent && parents.has(parent) && !seen.has(parent);
      parent = parents.get(root)
    ) {
      seen.add(parent);
      root = parent;
    }
    return root;
  });
  const userRoots = new Set(roots.filter((_, index) => sessionKind(sessions[index]) === "user"));
  return new Map(
    sessions.map(({ sessionId }, index) => [
      sessionId,
      userRoots.has(roots[index]!) ? "user" : "delegated",
    ]),
  );
}
