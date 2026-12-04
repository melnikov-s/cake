import { Store } from "r-state-tree";
import type { SessionReviewScope } from "../../contracts/application/session-review";
import {
  reviewTranscriptText,
  type SemanticReviewTarget,
} from "../../contracts/reviews/semantic-review";
import type { WorktreeChanges } from "../../contracts/worktrees/worktree-changes";
import type { ReviewDocument } from "../lib/semantic-review";
import { ClientContext } from "./context/ClientContext";
import type { ReviewsStore } from "./ReviewsStore";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import type { SessionRegistryStore } from "./SessionRegistryStore";

interface SemanticReviewStoreProps {
  catalog: SessionCatalogStore;
  registry: SessionRegistryStore;
  reviews: ReviewsStore;
}

/** One window's review, independent of whichever conversation and accessory are visible. */
export class SemanticReviewStore extends Store<SemanticReviewStoreProps> {
  document: ReviewDocument | undefined;
  opening = false;

  close = () => {
    this.document = undefined;
  };

  async open(sessionId: string, scope: SessionReviewScope) {
    if (this.opening) throw new Error("A Semantic Review is already opening.");
    if (this.document)
      throw new Error("Close the current Semantic Review before starting another.");
    this.opening = true;
    try {
      const { catalog, registry } = this.props;
      const target = await catalog.lookup(sessionId);
      if (
        !target ||
        target.sessionId !== sessionId ||
        target.resolved ||
        target.draft ||
        target.pending ||
        registry.isForkPreview(sessionId)
      )
        throw new Error("Semantic Review requires a non-resolved, saved Project Session.");

      const owner = target.workingDirectory;
      const existing = registry.peekSession(sessionId);
      const base =
        existing?.workspacePath === owner ? existing.changesStore.selectedBase : undefined;
      const initial = await ClientContext.consume(this)!.managedWorktrees.inspectChanges(
        { workspacePath: owner, base },
        { signal: this.signal },
      );
      let reviewTarget: SemanticReviewTarget;
      if (scope === "branch") {
        if (!initial.base || !initial.branchPointRevision)
          throw new Error("No comparison base for this branch.");
        reviewTarget = {
          kind: "branch",
          workspacePath: owner,
          base: initial.base,
          tip: initial.headRevision,
        };
      } else {
        reviewTarget = { kind: "tree", workspacePath: owner, parentSessionId: sessionId };
      }
      this.document = await this.startReview(sessionId, initial, reviewTarget);
      return { sessionId, workspacePath: owner, scope };
    } finally {
      this.opening = false;
    }
  }

  private async startReview(
    parentId: string,
    initial: WorktreeChanges,
    reviewTarget: SemanticReviewTarget,
  ): Promise<ReviewDocument> {
    const { kind: target, workspacePath: owner } = reviewTarget;
    const client = ClientContext.consume(this)!;
    const options = { signal: this.signal };
    const snap = await client.managedWorktrees.semanticReview(reviewTarget, options);
    const context: string[] = [];
    const notes: string[] = [];
    if (target === "tree")
      for (const { sessionId: id, workingDirectory } of snap.members) {
        const summary = this.props.catalog.find(id);
        let excerpts =
          this.props.registry
            .peekSession(id)
            ?.canonicalParts.flatMap((p) =>
              p.kind === "text" && p.status === "complete" ? [p.text] : [],
            ) ?? [];
        if (!excerpts.length) {
          try {
            const preview = await client.projectSessions.inspect(
              { workingDirectory, sessionId: id },
              options,
            );
            excerpts = reviewTranscriptText(preview.parts);
          } catch {
            notes.push("Transcript unavailable: " + (summary?.title ?? id));
          }
        }
        context.push(
          (summary?.title ?? id) +
            ": " +
            excerpts
              .slice(-5)
              .map((s) => s.slice(-1100))
              .join("\n"),
        );
      }
    const files = snap.files.map((f) => ({ ...f, key: f.path, branch: initial.branch }));
    const related = snap.related.map((f) => ({ ...f, key: f.path, branch: initial.branch }));
    const subjects = [...snap.subjects];
    const title =
      target === "tree"
        ? `${initial.branch} · Parent + ${snap.members.length - 1} child session${snap.members.length === 2 ? "" : "s"}`
        : `${initial.branch} → ${reviewTarget.base}`;
    const index = files
      .map(
        (f) => `${f.status} ${f.key}: ${f.symbols.map((s) => `${s.name} (${s.group})`).join(", ")}`,
      )
      .join("\n");
    const material = `${title}\n${subjects.join("\n")}\n${notes.join("\n")}\nChanged files:\n${index.slice(0, 60000)}\nSession context:\n${context.join("\n").slice(0, 30000)}\nPatches (bounded):\n${files
      .map((f) => `${f.key}\n${f.diff}`)
      .join("\n")
      .slice(0, 150000)}`;
    this.signal.throwIfAborted();
    const thread = await this.props.reviews.createThreadForSession(
      { sessionId: parentId, workingDirectory: owner },
      {
        view: "semantic-review",
        path: title,
        semanticTarget: target,
        start: { diffLine: 0 },
        end: { diffLine: 0 },
        contextBefore: "",
        contextAfter: "",
        selectedText: "",
        diff: material.slice(0, 262144),
      },
      "Summarize the change and identify the most important tradeoffs to inspect.",
      [],
      true,
    );
    if (!thread || !this.props.reviews.discussionSession(thread))
      throw new Error("Review Chat did not start.");
    return {
      title,
      target,
      parentId,
      workspacePath: owner,
      files,
      related,
      subjects,
      notes,
      thread,
    };
  }
}
