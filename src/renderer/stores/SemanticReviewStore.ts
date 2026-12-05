import { Store, observable } from "r-state-tree";
import type {
  BranchReviewComparison,
  SemanticReviewSnapshot,
} from "../../contracts/reviews/semantic-review";
import { reviewPatchMaterial, type ReviewDocument, type ReviewFile } from "../lib/semantic-review";
import {
  initialReviewQuestion,
  reviewFlowMaterialHeader,
} from "../../contracts/reviews/review-flow";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import type { ReviewsStore } from "./ReviewsStore";
import type { SessionCatalogStore } from "./SessionCatalogStore";
import type { SessionRegistryStore } from "./SessionRegistryStore";

interface SemanticReviewStoreProps {
  catalog: SessionCatalogStore;
  registry: SessionRegistryStore;
  reviews: ReviewsStore;
  navigationContext(): string;
}

interface ReviewRequest {
  id: number;
  sessionId: string;
}

export type SemanticReviewSurfaceState = ReviewRequest &
  (
    | { kind: "loading" }
    | { kind: "error"; message: string }
    | { kind: "ready"; cacheKey: string; document: ReviewDocument; checkingRevision: boolean }
  );

interface PreparedReview {
  revision: string;
  pending: Promise<ReviewDocument>;
  document?: ReviewDocument;
}

function cacheKey(session: { sessionId: string; projectPath: string; workingDirectory: string }) {
  return JSON.stringify([session.sessionId, session.projectPath, session.workingDirectory]);
}

/** Presentation follows navigation; prepared documents and Review Chat outlive the view. */
export class SemanticReviewStore extends Store<SemanticReviewStoreProps> {
  surface: SemanticReviewSurfaceState | undefined;
  private requestId = 0;
  private opening:
    | { sessionId: string; result: ReturnType<SemanticReviewStore["openBranch"]> }
    | undefined;
  private readonly prepared = observable(new Map<string, PreparedReview>());

  constructor(props: SemanticReviewStore["props"]) {
    super(props);
    this.reaction(() => this.props.navigationContext(), this.close);
  }

  close = () => {
    this.requestId += 1;
    this.opening = undefined;
    this.surface = undefined;
  };

  complete(id: number) {
    const surface = this.surface;
    if (surface?.kind !== "ready" || surface.checkingRevision || surface.id !== id) return false;
    this.prepared.delete(surface.cacheKey);
    return true;
  }

  open(sessionId: string) {
    if (this.opening?.sessionId === sessionId) return this.opening.result;
    const request = { id: ++this.requestId, sessionId };
    const result = this.openBranch(request);
    const opening = { sessionId, result };
    this.opening = opening;
    const clear = () => {
      if (this.opening === opening) this.opening = undefined;
    };
    void result.then(clear, clear);
    return result;
  }

  private isCurrent(request: ReviewRequest) {
    return !this.signal.aborted && this.requestId === request.id;
  }

  private requireCurrentSource(request: ReviewRequest, key: string) {
    if (!this.isCurrent(request)) throw new Error("Review opening was dismissed.");
    const { catalog } = this.props;
    const current = catalog.find(request.sessionId);
    if (
      catalog.resolutionState(request.sessionId) === true ||
      (current && cacheKey(current) !== key)
    )
      throw new Error("The source Project Session changed while opening its review.");
  }

  private async openBranch(request: ReviewRequest) {
    const { sessionId } = request;
    const { catalog, registry } = this.props;
    const known = catalog.find(sessionId);
    const cached = known && this.prepared.get(cacheKey(known))?.document;
    if (!cached) this.surface = { ...request, kind: "loading" };
    try {
      const target = cached ? known : await catalog.lookup(sessionId);
      if (
        !target ||
        target.sessionId !== sessionId ||
        target.resolved ||
        target.draft ||
        target.pending ||
        catalog.resolutionState(sessionId) === true ||
        registry.isForkPreview(sessionId)
      )
        throw new Error("Semantic Review requires a non-resolved, saved Project Session.");
      if (!this.isCurrent(request)) throw new Error("Review opening was dismissed.");

      const owner = target.workingDirectory;
      const key = cacheKey(target);
      // The prepared review can be read immediately, but don't let a stale
      // comparison accept actions before its refs have been checked.
      if (cached)
        this.surface = {
          ...request,
          kind: "ready",
          cacheKey: key,
          document: cached,
          checkingRevision: true,
        };
      const existing = registry.peekSession(sessionId);
      const base =
        existing?.workspacePath === owner ? existing.changesStore.selectedBase : undefined;
      const comparison = await ClientContext.consume(this)!.managedWorktrees.resolveBranchReview(
        { workspacePath: owner, base },
        { signal: this.signal },
      );
      this.requireCurrentSource(request, key);
      let entry = this.prepared.get(key);
      if (entry?.revision !== comparison.revision) {
        registry.load(sessionId, owner);
        const fresh: PreparedReview = {
          revision: comparison.revision,
          pending: this.prepare(sessionId, comparison),
        };
        this.prepared.set(key, fresh);
        void fresh.pending.then(
          (document) => {
            fresh.document = document;
          },
          () => {
            if (this.prepared.get(key) === fresh) this.prepared.delete(key);
          },
        );
        entry = fresh;
      }
      if (!entry.document) this.surface = { ...request, kind: "loading" };
      const document = entry.document ?? (await entry.pending);
      this.requireCurrentSource(request, key);
      this.surface = {
        ...request,
        kind: "ready",
        cacheKey: key,
        document,
        checkingRevision: false,
      };
      return { sessionId, workspacePath: owner, scope: "branch" as const };
    } catch (error) {
      if (this.isCurrent(request))
        this.surface = { ...request, kind: "error", message: describeError(error).message };
      throw error;
    }
  }

  private async prepare(
    sessionId: string,
    comparison: BranchReviewComparison,
  ): Promise<ReviewDocument> {
    const { range, branch } = comparison;
    const { workspacePath, baseName } = range;
    const client = ClientContext.consume(this)!;
    const snap = await client.managedWorktrees.semanticReview(range, { signal: this.signal });
    const title = `${branch} → ${baseName}`;
    const parent = { sessionId, workingDirectory: workspacePath };
    const files = snap.files.map((f) => ({ ...f, key: f.path, branch }));
    const reviews = this.props.reviews;
    const thread =
      (await reviews.findBranchReview(parent, snap.revision)) ??
      (await this.startReview(parent, title, snap, files));
    const review = thread ? reviews.discussionSession(thread) : undefined;
    if (!thread || !review) throw new Error("Review Chat did not start.");
    const material = review.thread.anchor.diff;
    const flowLinks = material.startsWith(reviewFlowMaterialHeader)
      ? (material.slice(reviewFlowMaterialHeader.length).split("\n\n", 1)[0] ?? "").split("\n")
      : [];
    return {
      title,
      parentId: sessionId,
      workspacePath,
      files,
      flowLinks,
      subjects: [...snap.subjects],
      thread,
    };
  }

  private async startReview(
    parent: { sessionId: string; workingDirectory: string },
    title: string,
    snap: SemanticReviewSnapshot,
    files: ReviewFile[],
  ) {
    const index = snap.files
      .map(
        (f) =>
          `${f.status} ${f.path}: ${f.symbols.map((s) => `${s.name} (${s.group})`).join(", ")}`,
      )
      .join("\n");
    const { links, patches } = reviewPatchMaterial(files);
    const flow = links.length ? `${reviewFlowMaterialHeader}${links.join("\n")}\n\n` : "";
    const subjects = [title, ...snap.subjects].join("\n").slice(0, 8000);
    const material = `${flow}${subjects}\nChanged files:\n${index.slice(0, 48000)}\nPatches (bounded):\n${patches}`;
    this.signal.throwIfAborted();
    return this.props.reviews.createThreadForSession(
      parent,
      {
        view: "semantic-review",
        path: title,
        semanticTarget: "branch",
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
