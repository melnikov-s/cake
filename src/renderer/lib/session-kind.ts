/** Presentation lane for active Project Sessions; never an ownership or authority boundary. */
export type SessionKind = "user" | "delegated";

export const sessionKinds: readonly SessionKind[] = ["user", "delegated"];

export const sessionKind = (
  session: { purpose?: "user" | "delegated" } | undefined,
): SessionKind => (session?.purpose === "delegated" ? "delegated" : "user");

export interface ActiveSessionFamilies {
  /** Each session's lane. A whole family shares one. */
  readonly kinds: ReadonlyMap<string, SessionKind>;
  /** Families in the My Sessions lane. Child sessions do not add to it. */
  readonly userFamilyCount: number;
}

/** Classify a single project's active families the same way in the list and in cold tab counts. */
export function classifyActiveFamilies(
  sessions: readonly {
    sessionId: string;
    familyParentSessionId?: string;
    handoff?: { currentSessionId: string };
    purpose?: "user" | "delegated";
  }[],
): ActiveSessionFamilies {
  const parents = new Map(
    sessions.map((session) => [
      session.sessionId,
      session.handoff?.currentSessionId ?? session.familyParentSessionId,
    ]),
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
  return {
    kinds: new Map(
      sessions.map(({ sessionId }, index) => [
        sessionId,
        userRoots.has(roots[index]!) ? "user" : "delegated",
      ]),
    ),
    userFamilyCount: userRoots.size,
  };
}
