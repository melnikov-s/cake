import { Store } from "r-state-tree";
import type { SessionReviewScope } from "../../contracts/application/session-review";
import {
  reviewTranscriptText,
  type SemanticReviewResult,
  type SemanticReviewTarget,
} from "../../contracts/reviews/semantic-review";
import type { WorktreeChanges } from "../../contracts/worktrees/worktree-changes";
import { reviewPatchMaterial, type ReviewDocument, type ReviewFile } from "../lib/semantic-review";
import {
  initialReviewQuestion,
  reviewFlowMaterialHeader,
} from "../../contracts/reviews/review-flow";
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
      registry.load(sessionId, owner);
      this.document = await this.openReview(sessionId, initial, reviewTarget);
      return { sessionId, workspacePath: owner, scope };
    } finally {
      this.opening = false;
    }
  }

  private async openReview(
    parentId: string,
    initial: WorktreeChanges,
    reviewTarget: SemanticReviewTarget,
  ): Promise<ReviewDocument> {
    const { kind: target, workspacePath: owner } = reviewTarget;
    const client = ClientContext.consume(this)!;
    const snap = await client.managedWorktrees.semanticReview(reviewTarget, {
      signal: this.signal,
    });
    const title =
      target === "tree"
        ? `${initial.branch} · Parent + ${snap.members.length - 1} child session${snap.members.length === 2 ? "" : "s"}`
        : `${initial.branch} → ${reviewTarget.base}`;
    const notes: string[] = [];
    const parent = { sessionId: parentId, workingDirectory: owner };
    const files = snap.files.map((f) => ({ ...f, key: f.path, branch: initial.branch }));
    const reviews = this.props.reviews;
    const thread =
      (await reviews.findSemanticReview(parent, target, snap.revision)) ??
      (await this.startReview(parent, target, title, snap, files, notes));
    const review = thread ? reviews.discussionSession(thread) : undefined;
    if (!thread || !review) throw new Error("Review Chat did not start.");
    const material = review.thread.anchor.diff;
    const flowLinks = material.startsWith(reviewFlowMaterialHeader)
      ? (material.slice(reviewFlowMaterialHeader.length).split("\n\n", 1)[0] ?? "").split("\n")
      : [];
    return {
      title,
      target,
      parentId,
      workspacePath: owner,
      files,
      flowLinks,
      subjects: [...snap.subjects],
      notes,
      thread,
    };
  }

  private async startReview(
    parent: { sessionId: string; workingDirectory: string },
    target: SessionReviewScope,
    title: string,
    snap: SemanticReviewResult,
    files: ReviewFile[],
    notes: string[],
  ) {
    const client = ClientContext.consume(this)!;
    const options = { signal: this.signal };
    const context: string[] = [];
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
    const index = snap.files
      .map(
        (f) =>
          `${f.status} ${f.path}: ${f.symbols.map((s) => `${s.name} (${s.group})`).join(", ")}`,
      )
      .join("\n");
    const { links, patches } = reviewPatchMaterial(files);
    const flow = links.length ? `${reviewFlowMaterialHeader}${links.join("\n")}\n\n` : "";
    const subjects = [title, ...snap.subjects, ...notes].join("\n").slice(0, 8000);
    const material = `${flow}${subjects}\nChanged files:\n${index.slice(0, 48000)}\nSession context:\n${context.join("\n").slice(0, 30000)}\nPatches (bounded):\n${patches}`;
    this.signal.throwIfAborted();
    return this.props.reviews.createThreadForSession(
      parent,
      {
        view: "semantic-review",
        path: title,
        semanticTarget: target,
        semanticRevision: snap.revision,
        start: { diffLine: 0 },
        end: { diffLine: 0 },
        contextBefore: "",
        contextAfter: "",
        selectedText: "",
        diff: material.slice(0, 262144),
      },
      initialReviewQuestion,
      [],
      true,
    );
  }
}
