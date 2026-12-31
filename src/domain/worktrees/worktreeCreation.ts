import { Effect, FileSystem, Path } from "effect";
import {
  defaultProjectSettings,
  type ProjectSettings,
} from "../../contracts/application/application-data";
import type { WorktreeRecord } from "../../contracts/worktrees/managed-worktree-data";
import { ManagedWorktreeError } from "../../contracts/worktrees/managed-worktrees-errors";
import { Git } from "../../services/git/Git";
import { localDefaultBranch } from "../../services/git/default-branch";
import {
  ManagedWorktrees,
  type WorktreeCheckoutPlan,
} from "../../services/worktrees/ManagedWorktrees";
import { lifecycleFromSettings } from "./worktreeLifecycle";

const normalize = (path: string) => path.replace(/\/+$/, "");
const slugify = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "") || "worktree";

/** Cake creation policy. The engine invokes planning under its repository lock, reserves the
 * planned branch, then owns checkout execution, persistence/rollback and deferred setup lifetime. */
export const createCheckout = Effect.fn("WorktreeCreation.createCheckout")(function* (
  projectPath: string,
  baseWorktreePath?: string,
  worktreeName?: string,
  settings?: ProjectSettings,
  backgroundSetup = false,
  /** Makes the merge queue's own checkout, for merging into this branch. */
  mergeTarget?: string,
  /** Runs before Git creates the branch. */
  onPlanned?: (branch: string) => Effect.Effect<void, ManagedWorktreeError>,
) {
  const worktrees = yield* ManagedWorktrees;
  const invalid = (message: string) =>
    new ManagedWorktreeError({
      operation: backgroundSetup
        ? "ManagedWorktrees.createWithBackgroundSetup"
        : "ManagedWorktrees.create",
      message,
    });
  const prepare = Effect.fn("WorktreeCreation.prepare")(
    function* (
      root: string,
      registeredProjectPath: string,
      records: ReadonlyArray<WorktreeRecord>,
    ) {
      const git = yield* Git;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const defaultBranch = Effect.fn("WorktreeCreation.defaultBranch")(function* (root: string) {
        const remote = yield* localDefaultBranch(root);
        if (remote !== undefined) return remote || "main";
        const current = yield* git.run(root, ["rev-parse", "--abbrev-ref", "HEAD"]).pipe(
          Effect.map((value) => value.trim()),
          Effect.option,
        );
        return current._tag === "Some" && current.value !== "HEAD" ? current.value : "main";
      });
      const normalizedBase = baseWorktreePath && normalize(baseWorktreePath);
      const parent = normalizedBase
        ? records.find(
            (entry) =>
              ["active", "landed"].includes(entry.state ?? "active") &&
              normalize(entry.worktreePath) === normalizedBase,
          )
        : undefined;
      const projectBase =
        normalizedBase === registeredProjectPath || normalizedBase === normalize(root);
      if (
        normalizedBase &&
        ((!parent && !projectBase) || (parent && parent.projectPath !== registeredProjectPath))
      )
        return yield* invalid("Cake could not find that base worktree");
      const sourcePath = parent?.worktreePath ?? (projectBase ? normalizedBase : root);
      if (!sourcePath || !(yield* fs.exists(sourcePath)))
        return yield* invalid("The base worktree no longer exists");
      const slug = slugify(path.basename(root));
      const requestedName = worktreeName ?? slug;
      if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(requestedName))
        return yield* invalid("Invalid worktree name");
      const directory = path.join(path.dirname(root), `.${slug}-worktrees`);
      const base = Effect.gen(function* () {
        const baseBranch = mergeTarget
          ? mergeTarget
          : parent
            ? parent.branch
            : projectBase
              ? (yield* git.run(sourcePath, ["rev-parse", "--abbrev-ref", "HEAD"])).trim()
              : yield* defaultBranch(root);
        if (baseBranch === "HEAD")
          return yield* invalid("Check out a branch before creating a child worktree.");
        const baseCommit = (yield* git.run(sourcePath, [
          "rev-parse",
          normalizedBase ? "HEAD" : mergeTarget ? `refs/heads/${mergeTarget}` : baseBranch,
        ])).trim();
        return { baseBranch, baseCommit };
      });
      const unusedName = Effect.gen(function* () {
        // Tools that pick their own location usually name it after the worktree, so a name must not
        // already appear in any checkout path of this repository.
        const usedNames = new Set(
          (yield* git.run(root, ["worktree", "list", "--porcelain"]))
            .split("\n")
            .filter((line) => line.startsWith("worktree "))
            .flatMap((line) => line.slice("worktree ".length).split("/")),
        );
        const prefix = requestedName.slice(0, 56).replace(/-+$/g, "") || "worktree";
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const candidate = `${prefix}-${crypto.randomUUID().slice(0, 6)}`;
          if (
            !usedNames.has(candidate) &&
            (yield* Effect.result(
              git.run(root, ["rev-parse", "--verify", "-q", `refs/heads/agent/${candidate}`]),
            ))._tag !== "Success" &&
            !(yield* fs.exists(path.join(directory, candidate)))
          ) {
            return candidate;
          }
        }
        return yield* invalid("Cake could not generate a unique worktree name");
      });
      const subpath = git
        .run(registeredProjectPath, ["rev-parse", "--show-prefix"])
        .pipe(Effect.map((value) => value.trim().replace(/\/+$/, "")));
      // Independent reads: one after another they add a noticeable wait to every new session.
      const [{ baseBranch, baseCommit }, name, projectSubpath] = yield* Effect.all(
        [base, unusedName, subpath],
        { concurrency: "unbounded" },
      );
      const plan: WorktreeCheckoutPlan = {
        projectPath: registeredProjectPath,
        branch: `agent/${name}`,
        baseBranch,
        baseCommit,
        projectSubpath,
        checkoutPath: path.join(directory, name),
        lifecycle: lifecycleFromSettings(settings ?? defaultProjectSettings()),
      };
      if (parent) Object.assign(plan, { parentWorktreePath: parent.worktreePath });
      if (mergeTarget) Object.assign(plan, { mergeBatch: true });
      if (onPlanned) yield* onPlanned(plan.branch);
      return plan;
    },
    Effect.mapError((cause) => invalid(cause.message)),
  );
  return yield* worktrees.createCheckout(
    projectPath,
    prepare,
    backgroundSetup,
    baseWorktreePath && normalize(baseWorktreePath),
  );
});
