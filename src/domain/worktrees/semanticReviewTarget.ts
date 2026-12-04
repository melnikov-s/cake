import { Effect } from "effect";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import {
  familyChildren,
  familyMember,
  type SessionFamilyMember,
} from "../../contracts/session-families/session-family-document";
import { ProjectAccess } from "../../services/projects/ProjectAccess";
import { Git } from "../../services/git/Git";
import { makeContributionRepository } from "../../services/worktrees/WorktreeContribution";
import { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import type { SemanticReviewTarget } from "../../contracts/reviews/semantic-review";
import { inspect, reviewRevision } from "./semanticReview";

const unavailable = (reason: string) =>
  new ManagedWorktreeError({
    operation: "semanticReview",
    message: `Session tree review unavailable: ${reason}`,
  });

/** Membership comes from durable family records, including closed sessions with no current catalog row. */
export const inspectTarget = Effect.fn("SemanticReview.inspectTarget")(function* (
  target: SemanticReviewTarget,
) {
  if (target.kind === "branch")
    return { ...(yield* inspect({ ...target, branchBase: true })), members: [] };
  const access = yield* ProjectAccess;
  if (
    (yield* access
      .resolveSessionWorkingDirectory(target.parentSessionId)
      .pipe(Effect.mapError((e) => unavailable(e.message)))) !== target.workspacePath ||
    !(yield* access.isAllowed(target.workspacePath))
  )
    return yield* unavailable("The selected session does not own this working directory.");
  const family = yield* (yield* SessionFamilyStorage)
    .familyForMember(target.parentSessionId)
    .pipe(Effect.mapError((e) => unavailable(e.message)));
  const root = family
    ? familyMember(family, target.parentSessionId)
    : { sessionId: target.parentSessionId, workingDirectory: target.workspacePath };
  if (!root || root.workingDirectory !== target.workspacePath)
    return yield* unavailable("The selected session has no matching family location.");
  const members: SessionFamilyMember[] = [root];
  if (family)
    for (const member of members) members.push(...familyChildren(family, member.sessionId));
  const records = yield* (yield* ManagedWorktrees)
    .records()
    .pipe(Effect.mapError((e) => unavailable(e.message)));
  const git = yield* Git;
  const rangeFor = Effect.fn("SemanticReview.memberRange")(function* (member: SessionFamilyMember) {
    const label = member === root ? "parent" : `child ${member.sessionId}`;
    const path = member.managedWorktreePath ?? member.workingDirectory;
    const record = records.find((r) => r.worktreePath === path);
    if (!record || (family && record.projectPath !== family.projectPath))
      return yield* unavailable(`No recorded contribution range for ${label} (${path}).`);
    const repository = makeContributionRepository(record.projectPath, git);
    const evidence = yield* (
      record.state === "discarded" || record.state === "resolved"
        ? repository.retiredEvidence(record)
        : repository.inspect(record)
    ).pipe(
      Effect.mapError((cause) =>
        unavailable(
          `${label} (${path}): ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      ),
    );
    if (!evidence.baseline)
      return yield* unavailable(
        `${label} (${path}): ${evidence.unavailableReason ?? "Missing baseline"}`,
      );
    return { base: evidence.baseline, tip: evidence.tip, record };
  });
  // Require a parent range before inspecting any child. Never substitute a branch fork point for missing contribution evidence.
  const parent = yield* rangeFor(root);
  const included = new Set(
    members.map((member) => member.managedWorktreePath ?? member.workingDirectory),
  );
  const seen = new Set([parent.record.worktreePath]);
  const children: { base: string; tip: string }[] = [];
  for (const member of members.slice(1)) {
    const path = member.managedWorktreePath ?? member.workingDirectory;
    if (seen.has(path)) continue;
    const child = yield* rangeFor(member);
    const landingTarget = child.record.parentWorktreePath ?? child.record.projectPath;
    // A recorded landing into an included checkout already belongs to its current net tree, including later edits/reverts after a squash.
    const acknowledged = included.has(landingTarget) ? child.record.landedSourceCommit : undefined;
    seen.add(path);
    if (acknowledged === child.tip) continue;
    if (acknowledged) {
      yield* git
        .run(parent.record.projectPath, ["merge-base", "--is-ancestor", acknowledged, child.tip])
        .pipe(
          Effect.mapError(() =>
            unavailable(
              `Cannot prove the remaining contribution after landing ${child.record.branch}.`,
            ),
          ),
        );
      // Imported history can carry upstream edits that aren't work by this family. A raw suffix is only a proven local delta for a linear continuation.
      const merges = yield* git
        .run(parent.record.projectPath, [
          "rev-list",
          "--merges",
          "--max-count=1",
          `${acknowledged}..${child.tip}`,
        ])
        .pipe(Effect.mapError((e) => unavailable(e.message)));
      if (merges.trim())
        return yield* unavailable(
          `Cannot isolate post-landing edits from merged history in ${child.record.branch}.`,
        );
    }
    children.push({ base: acknowledged ?? child.base, tip: child.tip });
  }
  const snapshot = yield* inspect({
    workspacePath: parent.record.projectPath,
    base: parent.base,
    tip: parent.tip,
    children,
  });
  const locations = members.map(({ sessionId, workingDirectory }) => ({
    sessionId,
    workingDirectory,
  }));
  return {
    ...snapshot,
    // Membership also determines whose transcript context was included.
    revision: reviewRevision([target.kind, snapshot.revision, locations]),
    members: locations,
  };
});
