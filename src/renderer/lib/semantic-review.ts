import type { SessionReviewScope } from "../../contracts/application/session-review";
import type { SemanticReviewFile } from "../../contracts/reviews/semantic-review";

export interface ReviewFile extends SemanticReviewFile {
  key: string;
  branch: string;
}
export interface ReviewDocument {
  title: string;
  target: SessionReviewScope;
  parentId: string;
  workspacePath: string;
  files: ReviewFile[];
  related: ReviewFile[];
  subjects: string[];
  notes: string[];
  thread: string;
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
