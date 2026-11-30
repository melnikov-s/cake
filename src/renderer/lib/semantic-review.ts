import type { SemanticReviewFile } from "../../contracts/reviews/semantic-review";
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
  files: ReviewFile[];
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
  const ids = new Set([parentId]);
  if (target === "tree")
    for (const id of ids) {
      for (const s of catalog.sessions)
        if ((s.familyParentSessionId ?? s.parentSessionId) === id) ids.add(s.sessionId);
    }
  const paths = new Set([owner]);
  const context: string[] = [];
  const notes: string[] = [];
  if (target === "tree")
    for (const id of ids) {
      const summary = catalog.find(id);
      if (summary) paths.add(summary.workingDirectory);
      let excerpts =
        root.sessionRegistry
          .peekSession(id)
          ?.canonicalParts.flatMap((p) =>
            p.kind === "text" && p.status === "complete" ? [p.text] : [],
          ) ?? [];
      if (!excerpts.length && summary) {
        try {
          const preview = await root.client.projectSessions.inspect({
            workingDirectory: summary.workingDirectory,
            sessionId: id,
          });
          excerpts = preview.parts.flatMap((p) =>
            p &&
            typeof p === "object" &&
            !Array.isArray(p) &&
            "kind" in p &&
            p.kind === "text" &&
            "text" in p &&
            typeof p.text === "string"
              ? [p.text]
              : [],
          );
        } catch {
          notes.push("Transcript unavailable: " + summary.title);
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
  const files: ReviewFile[] = [];
  const subjects: string[] = [];
  const ranges: { base: string; tip: string }[] = [];
  for (const workspacePath of paths) {
    const record = catalog.managedWorktree(workspacePath);
    const retired =
      workspacePath !== owner && (record?.state === "resolved" || record?.state === "landed");
    const data =
      workspacePath === owner
        ? initial
        : retired
          ? undefined
          : await root.client.managedWorktrees.inspectChanges({ workspacePath, base: undefined });
    const base =
      target === "tree"
        ? (data?.baseRevision ?? record?.baseCommit ?? data?.branchPointRevision)
        : data?.base;
    const tip = data?.headRevision ?? record?.landedSourceCommit;
    if (!base || !tip) {
      notes.push(`No recorded comparison range for ${data?.branch ?? workspacePath}.`);
      continue;
    }
    if (!ranges.some((r) => r.base === base && r.tip === tip)) ranges.push({ base, tip });
  }
  const [first, ...children] = ranges;
  if (first) {
    const snap = await root.client.managedWorktrees.semanticReview({
      workspacePath: owner,
      ...first,
      children,
      branchBase: target === "branch",
    });
    subjects.push(...snap.subjects);
    for (const f of snap.files) files.push({ ...f, key: f.path, branch: initial.branch });
  }
  const title =
    target === "tree"
      ? `${initial.branch} · Parent + ${ids.size - 1} child sessions`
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
  return { title, target, parentId, files, subjects, notes, thread } satisfies ReviewDocument;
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
