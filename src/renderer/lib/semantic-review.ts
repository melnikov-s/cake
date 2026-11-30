import {
  reviewTranscriptText,
  type SemanticReviewFile,
} from "../../contracts/reviews/semantic-review";
import type { RootStore } from "../stores/RootStore";
import type { SessionChangesStore } from "../stores/SessionChangesStore";

export type ReviewTarget = "branch" | "tree";
export interface ReviewFile extends SemanticReviewFile {
  key: string;
  branch: string;
}
export interface ReviewDocument {
  title: string;
  target: ReviewTarget;
  parentId: string;
  workspacePath: string;
  files: ReviewFile[];
  related: ReviewFile[];
  subjects: string[];
  notes: string[];
  thread: string;
}

export async function startReview(
  root: RootStore,
  store: SessionChangesStore,
  target: ReviewTarget,
) {
  const parentId = store.props.sessionId?.();
  const initial = store.data;
  if (!parentId || !initial) throw new Error("Select a Project Session to review.");
  const owner = store.props.workspacePath();
  const catalog = root.sessionCatalogStore;
  if (target === "branch" && !initial.base) throw new Error("No comparison base for this branch.");
  const snap = await root.client.managedWorktrees.semanticReview(
    target === "tree"
      ? { kind: "tree", workspacePath: owner, parentSessionId: parentId }
      : { kind: "branch", workspacePath: owner, base: initial.base!, tip: initial.headRevision },
  );
  const context: string[] = [];
  const notes: string[] = [];
  if (target === "tree")
    for (const { sessionId: id, workingDirectory } of snap.members) {
      const summary = catalog.find(id);
      let excerpts =
        root.sessionRegistry
          .peekSession(id)
          ?.canonicalParts.flatMap((p) =>
            p.kind === "text" && p.status === "complete" ? [p.text] : [],
          ) ?? [];
      if (!excerpts.length) {
        try {
          const preview = await root.client.projectSessions.inspect({
            workingDirectory,
            sessionId: id,
          });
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
      : `${initial.branch} → ${initial.base ?? "base"}`;
  const index = files
    .map(
      (f) => `${f.status} ${f.key}: ${f.symbols.map((s) => `${s.name} (${s.group})`).join(", ")}`,
    )
    .join("\n");
  const material = `${title}\n${subjects.join("\n")}\n${notes.join("\n")}\nChanged files:\n${index.slice(0, 60000)}\nSession context:\n${context.join("\n").slice(0, 30000)}\nPatches (bounded):\n${files
    .map((f) => `${f.key}\n${f.diff}`)
    .join("\n")
    .slice(0, 150000)}`;
  const thread = await root.reviewsStore.createThreadForSession(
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
  if (!thread) throw new Error("Review Chat did not start.");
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
  } satisfies ReviewDocument;
}

export function relativeDependency(
  file: ReviewFile,
  specifier: string,
  files: readonly ReviewFile[],
) {
  if (!specifier.startsWith(".")) return undefined;
  const parts = file.path.split("/").slice(0, -1);
  for (const s of specifier.split("/")) {
    if (s === "..") parts.pop();
    else if (s !== ".") parts.push(s);
  }
  const path = parts.join("/").replace(/\.js$/, "");
  return files.find(
    (f) =>
      f.branch === file.branch &&
      [path, path + ".ts", path + ".tsx", path + "/index.ts", path + "/index.tsx"].includes(f.path),
  );
}
